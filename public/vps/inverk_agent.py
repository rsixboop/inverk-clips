#!/usr/bin/env python3
"""Inverk VPS agent: outbound-only link between this Debian VPS and the Inverk Clips app.

- Pairs once with a one-time code from the app; token kept in /etc/inverk-agent/token (0600), never sent anywhere but the app.
- Heartbeat every 30 s with the last server timestamp it received and systemd service states.
- Mirrors allowlisted non-secret fields of the reddit-studio SQLite (stories+archive_text, settings id=1) and Buffer channels/drafts/queue (key read from local buffer.key, never uploaded).
- Buffer is rate limited per plan (15 min / 24 h / rolling 30 days): automatic refresh is one request every BUFFER_REFRESH_S, and any 429 pauses
  every Buffer call until the reset time Buffer reports (or an exponential fallback), persisted in buffer.json so restarts do not hammer it.
- Executes only allowlisted operations; each command id runs at most once. TikTok posting requires explicit account authorization.
Stdlib only.
"""
import calendar, json, os, queue, re, shutil, sqlite3, subprocess, sys, tempfile, threading, time, urllib.request, urllib.error, urllib.parse

VERSION = "1.15"
CONF_DIR = os.environ.get("INVERK_AGENT_CONF", "/etc/inverk-agent")
STATE_DIR = os.environ.get("INVERK_AGENT_STATE", "/var/lib/inverk-agent")
DEFAULTS = {"server": "https://inverk-clips.lovable.app", "db": "/var/lib/inverk-studio/reddit-studio.sqlite3",
            "buffer_key": "/var/lib/inverk-studio/buffer.key", "units": [], "unit_glob": "inverk*",
            "rows_per_table": 500}
OPS = {"reddit.add", "collect.set", "service.restart", "sync.now", "buffer.refresh", "buffer.check_post", "buffer.create_draft", "buffer.ready_post", "pack.render",
       "youtube.connect", "youtube.disconnect", "youtube.upload", "youtube.refresh", "buffer.delete_post"}

def log(*a): print(time.strftime("%H:%M:%S"), *a, flush=True)

def conf():
    c = dict(DEFAULTS)
    try:
        with open(os.path.join(CONF_DIR, "config.json")) as f: c.update(json.load(f))
    except FileNotFoundError: pass
    return c

def token():
    try:
        with open(os.path.join(CONF_DIR, "token")) as f: return f.read().strip()
    except FileNotFoundError: return ""

def call(c, body, tok=None):
    data = json.dumps(body, default=str).encode()
    for _ in range(3):
        req = urllib.request.Request(c["server"].rstrip("/") + "/api/public/vps/agent", data=data,
            headers={"content-type": "application/json", "user-agent": "inverk-agent/" + VERSION, **({"authorization": "Bearer " + tok} if tok else {})}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=30) as r: return json.loads(r.read() or b"{}")
        except urllib.error.HTTPError as e:
            # App moved to a custom primary domain: urllib never re-POSTs a 307/308. Follow it and remember the new
            # origin (in memory and in config.json) so the agent keeps working (2026-11-30 outage).
            loc = e.headers.get("location") if e.code in (301, 302, 307, 308) else None
            origin = "/".join(urllib.parse.urljoin(req.full_url, loc).split("/")[:3]) if loc else None
            if origin and origin.startswith("https://") and origin != c["server"].rstrip("/"):
                log("app moved:", c["server"], "->", origin); c["server"] = origin
                try:
                    p = os.path.join(CONF_DIR, "config.json")
                    with open(p) as f: cur = json.load(f)
                    cur["server"] = origin
                    with open(p + ".tmp", "w") as f: json.dump(cur, f)
                    os.replace(p + ".tmp", p)
                except Exception: pass
                continue
            detail = e.read()[:300].decode("utf-8", "replace")
            raise RuntimeError(f"HTTP {e.code} {detail}") from None
    raise RuntimeError("too many redirects")

# ---------- state (idempotency) ----------
def load_state():
    try:
        with open(os.path.join(STATE_DIR, "state.json")) as f: return json.load(f)
    except Exception: return {"done": {}}
def save_state(s):
    os.makedirs(STATE_DIR, exist_ok=True); p = os.path.join(STATE_DIR, "state.json.tmp")
    s["done"] = dict(list(s["done"].items())[-500:])
    with open(p, "w") as f: json.dump(s, f)
    os.replace(p, os.path.join(STATE_DIR, "state.json"))

# ---------- sqlite (studio.py schema: stories, archive_text, settings id=1) ----------
REDDIT = re.compile(r"^https://(?:www\.|old\.|new\.)?reddit\.com/r/([A-Za-z0-9_]{2,21})/comments/([a-z0-9]{3,12})(?:/|$)", re.I)
def parse_reddit(url):
    m = REDDIT.match(url.strip())
    if not m: raise RuntimeError("not a reddit /r/<sub>/comments/<id>/ url")
    return m.group(1), "t3_" + m.group(2).lower()

def ro(c): return sqlite3.connect(f"file:{c['db']}?mode=ro", uri=True, timeout=10)
def rw(c): return sqlite3.connect(c["db"], timeout=15, isolation_level=None)
def fix_owner(c):
    """The studio service owns the db (DynamicUser); keep sidecar files owned by it after our writes."""
    try:
        st = os.stat(c["db"])
        for sfx in ("-wal", "-shm", "-journal"):
            p = c["db"] + sfx
            if os.path.exists(p): os.chown(p, st.st_uid, st.st_gid)
    except OSError: pass

def mirror_db(c, tok):
    if not os.path.exists(c["db"]): return {"db": "missing"}
    con = ro(c)
    try:
        rows = con.execute("""select s.id, s.community, s.title, s.url, s.seen, a.body, a.manual
            from stories s left join archive_text a on a.id = s.id order by s.rowid desc limit ?""", (int(c["rows_per_table"]),)).fetchall()
        stories = [{"key": r[0], "data": {"community": r[1], "title": r[2], "url": r[3], "seen": bool(r[4]),
                    "body": (r[5] or "")[:4000] if r[5] is not None else None, "manual": bool(r[6]) if r[6] is not None else False}} for r in rows]
        srow = con.execute("select enabled, minutes from settings where id = 1").fetchone()
    finally: con.close()
    call(c, {"action": "mirror", "kind": "stories", "rows": stories, "full": True}, tok)
    call(c, {"action": "mirror", "kind": "settings", "rows": [{"key": "1", "data": {"enabled": bool(srow[0]), "minutes": srow[1]}}] if srow else [], "full": True}, tok)
    return {"db": "ok", "stories": len(stories)}

def op_reddit_add(c, a):
    community, sid = parse_reddit(a["url"])
    title = (a.get("title") or "").strip(); body = a.get("body")
    con = rw(c)
    try:
        con.execute("begin immediate")
        try:
            existed = con.execute("select 1 from stories where id = ?", (sid,)).fetchone() is not None
            if not existed:
                con.execute("insert into stories (id, community, title, url, seen) values (?, ?, ?, ?, 0)", (sid, community, title, a["url"].strip()))
            elif title:
                con.execute("update stories set title = ? where id = ?", (title, sid))
            if body is not None and body.strip():
                con.execute("insert into archive_text (id, body, manual) values (?, ?, 1) on conflict(id) do update set body = excluded.body, manual = 1", (sid, body))
            con.execute("commit")
        except Exception:
            con.execute("rollback"); raise
    finally: con.close(); fix_owner(c)
    return {"id": sid, "community": community, "existing": existed, "body": bool(body and body.strip())}

def op_collect_set(c, a):
    con = rw(c)
    try:
        con.execute("begin immediate")
        try:
            if con.execute("update settings set enabled = ?, minutes = ? where id = 1", (1 if a["enabled"] else 0, int(a["minutes"]))).rowcount == 0:
                con.execute("insert into settings (id, enabled, minutes) values (1, ?, ?)", (1 if a["enabled"] else 0, int(a["minutes"])))
            con.execute("commit")
        except Exception:
            con.execute("rollback"); raise
    finally: con.close(); fix_owner(c)
    return {"enabled": a["enabled"], "minutes": a["minutes"]}

# ---------- systemd ----------
def units(c):
    us = list(c["units"])
    try:
        out = subprocess.run(["systemctl", "list-units", c["unit_glob"], "--all", "--plain", "--no-legend", "--type=service,timer"], capture_output=True, text=True, timeout=10).stdout
        us += [l.split()[0] for l in out.splitlines() if l.strip()]
    except Exception: pass
    return sorted({u for u in us if u != "inverk-agent.service"})

def services(c):
    res = {}
    for u in units(c):
        try:
            out = subprocess.run(["systemctl", "show", u, "-p", "ActiveState,SubState,Result,ActiveEnterTimestamp"], capture_output=True, text=True, timeout=10).stdout
            kv = dict(l.split("=", 1) for l in out.splitlines() if "=" in l)
            res[u] = {"active": kv.get("ActiveState", "?"), "sub": kv.get("SubState"), "result": kv.get("Result"), "since": kv.get("ActiveEnterTimestamp")}
        except Exception as e: res[u] = {"active": "unknown", "result": type(e).__name__}
    return res

def op_restart(c, a):
    if a["unit"] not in units(c): raise RuntimeError("unit not in allowlist")
    r = subprocess.run(["systemctl", "restart", a["unit"]], capture_output=True, text=True, timeout=60)
    if r.returncode: raise RuntimeError(r.stderr.strip()[:300] or f"exit {r.returncode}")
    return {"unit": a["unit"], "restarted": True}

# ---------- Buffer (GraphQL only, https://api.buffer.com) ----------
BUFFER_URL = "https://api.buffer.com"
BUFFER_REFRESH_S = int(os.environ.get("INVERK_BUFFER_REFRESH_S", "7200"))  # automatic refresh: 12 requests/day
BUFFER_MIN_GAP_S = int(os.environ.get("INVERK_BUFFER_MIN_GAP_S", "600"))  # no refresh closer than this, manual or automatic
BUFFER_BACKOFF_MIN_S, BUFFER_BACKOFF_MAX_S = 900, 86400
WINDOW_S = {"15m": 900, "24h": 86400, "1d": 86400, "30d": 86400}  # 30-day window: re-probe daily, never sooner
def buffer_key(c):
    with open(c["buffer_key"]) as f: return f.read().strip()

class BufferRateLimited(RuntimeError): pass

def load_buf():
    try:
        with open(os.path.join(STATE_DIR, "buffer.json")) as f: return json.load(f)
    except Exception: return {}
def save_buf(b):
    os.makedirs(STATE_DIR, exist_ok=True); p = os.path.join(STATE_DIR, "buffer.json.tmp")
    with open(p, "w") as f: json.dump(b, f)
    os.replace(p, os.path.join(STATE_DIR, "buffer.json"))

def iso(t): return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t))
def parse_reset(v):
    """RateLimit-Reset may be an ISO timestamp, epoch seconds or seconds-from-now; Retry-After is seconds."""
    if not v: return None
    v = str(v).strip()
    try:
        n = float(v); return n if n > 1e9 else time.time() + n
    except ValueError: pass
    try:
        from datetime import datetime
        return datetime.fromisoformat(v.replace("Z", "+00:00")).timestamp()
    except ValueError: return None

def rate_headers(h):
    return {k: h.get("RateLimit-" + k.capitalize()) for k in ("limit", "remaining", "reset")} if h else {}

def key_fingerprint(c):
    import hashlib
    try: return hashlib.sha256(buffer_key(c).encode()).hexdigest()[:16]
    except Exception: return None

def sync_key(c):
    """Limits belong to the API key: when buffer.key is replaced, forget the old key's backoff and caches."""
    fp = key_fingerprint(c); b = load_buf()
    if fp and b.get("key_fp") != fp:
        b = {"key_fp": fp, "last_refresh_at": b.get("last_refresh_at", 0)} if b.get("key_fp") else {**b, "key_fp": fp}
        save_buf(b)

def backoff_until():
    """Epoch seconds until which no Buffer request may be made (0 when free)."""
    u = load_buf().get("backoff_until", 0)
    return u if u > time.time() else 0

def refresh_due(min_gap=BUFFER_MIN_GAP_S):
    """Seconds to wait before the next refresh may run (0 = allowed). Persisted, so restarts cannot trigger extra calls."""
    last = load_buf().get("last_refresh_at", 0)
    return max(0, last + min_gap - time.time())

def note_429(headers, body):
    b = load_buf(); now = time.time()
    window = None
    try: window = (json.loads(body).get("errors") or [{}])[0].get("extensions", {}).get("window")
    except Exception: pass
    until = parse_reset(headers.get("Retry-After") if headers else None) or parse_reset(headers.get("RateLimit-Reset") if headers else None)
    if not until or until <= now:
        streak = int(b.get("streak", 0))
        until = now + max(WINDOW_S.get(window, 0), min(BUFFER_BACKOFF_MAX_S, BUFFER_BACKOFF_MIN_S * 4 ** streak))
    until = min(until, now + 31 * 86400)
    b.update({"backoff_until": until, "window": window, "streak": int(b.get("streak", 0)) + 1, "last_429": iso(now), "rate": rate_headers(headers)})
    save_buf(b); return b

def gql(c, query, variables=None, timeout=30):
    u = backoff_until()
    if u: raise BufferRateLimited(f"Buffer API: HTTP 429 (limit), next attempt after {iso(u)}")
    req = urllib.request.Request(BUFFER_URL, data=json.dumps({"query": query, "variables": variables or {}}).encode(),
        headers={"content-type": "application/json", "authorization": "Bearer " + buffer_key(c), "user-agent": "inverk-agent/" + VERSION}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            out = json.loads(r.read()); rate = rate_headers(r.headers)
    except urllib.error.HTTPError as e:
        if e.code == 429:
            try: body = e.read()[:2000]
            except Exception: body = b""
            b = note_429(e.headers, body)
            raise BufferRateLimited(f"Buffer API: HTTP 429 (limit {b.get('window') or '?'}), next attempt after {iso(b['backoff_until'])}") from None
        raise
    b = load_buf()
    if b.get("streak") or b.get("backoff_until") or any(rate.values()):
        b.update({"backoff_until": 0, "streak": 0, "rate": rate}); save_buf(b)
    if out.get("errors"): raise RuntimeError("Buffer GraphQL: " + "; ".join(str(e.get("message", ""))[:120] for e in out["errors"]))
    return out["data"]

Q_ORGS = "query { account { organizations { id } } }"
Q_CHANNELS = "query Ch($id: OrganizationId!) { channels(input: {organizationId: $id}) { id name service isDisconnected isLocked isQueuePaused } }"
# Introspection only to discover whether Buffer exposes an audience/follower number on Channel; never guessed into the main query.
Q_CHANNEL_FIELDS = "query { __type(name: \"Channel\") { fields { name type { kind name ofType { kind name } } } } va: __type(name: \"VideoAssetInput\") { inputFields { name } } vm: __type(name: \"VideoMetadataInput\") { inputFields { name } } }"
FIELDS_V = 2  # bump to re-run the daily schema discovery right after an update

def thumb_supported(d):
    """Buffer video cover (metadata.thumbnailOffset, ms) is used only when introspection shows the input exists, so a
    schema change can never turn a submission into an ambiguous failure."""
    names = lambda k: {f.get("name") for f in ((d or {}).get(k) or {}).get("inputFields") or []}
    return "metadata" in names("va") and "thumbnailOffset" in names("vm")
FOLLOWER_FIELD = re.compile(r"^(followers?(Count)?|followerCount|audience(Size|Count)?|fanCount|subscribers?(Count)?)$", re.I)
def follower_field(fields):
    for f in fields or []:
        t = f.get("type") or {}; t = t.get("ofType") or t if t.get("kind") == "NON_NULL" else t
        if FOLLOWER_FIELD.match(f.get("name", "")) and t.get("kind") == "SCALAR" and t.get("name") in ("Int", "Float"): return f["name"]
    return None
Q_CHANNEL = "query Ch($id: ChannelId!) { channel(input: {id: $id}) { id service isDisconnected isLocked } }"
POST_STATUSES = ("sent", "draft", "scheduled")
def posts_field(status, metrics=True):
    extra = "metrics { type name value unit } metricsUpdatedAt" if metrics else ""
    return """%s: posts(first: 50, input: {organizationId: $id,
      sort: [{field: createdAt, direction: desc}], filter: {status: [%s]}}) {
      edges { node { id text status dueAt sentAt externalLink error { message } channelId assets { mimeType source status } %s } } pageInfo { hasNextPage } }""" % (status, status, extra)
def posts_query(status, metrics=True):
    return "query Posts($id: OrganizationId!) { %s }" % posts_field(status, metrics)
def org_query(metrics=True, follower=None):
    """Channels and all three post lists in ONE request (aliases), so a refresh costs one rate-limit unit per organization."""
    f = (" " + follower) if follower else ""
    return "query Org($id: OrganizationId!) { channels(input: {organizationId: $id}) { id name service isDisconnected isLocked isQueuePaused%s } %s }" % (
        f, " ".join(posts_field(s, metrics) for s in POST_STATUSES))
M_DRAFT = """mutation Draft($input: CreatePostInput!) { createPost(input: $input) {
  ... on PostActionSuccess { post { id } } ... on MutationError { message } } }"""

TT_RECHECK_S = 6 * 3600
def tiktok_gone(posts):
    """Buffer never learns that the owner deleted a published TikTok (e.g. after TikTok muted its sound), so the
    server would keep counting it as today's post. TikTok's public oEmbed answers 4xx for removed/private videos:
    mark those posts `tiktok_gone` so autopost refills the plan. Checked ≤ every 6 h per post, only for posts sent in
    the last 7 days; a run where most checks fail is treated as TikTok blocking us, not as deletions."""
    b = load_buf(); cache = b.setdefault("tt_gone", {}); now = time.time(); fresh = []
    for p in posts:
        d = p["data"]; link = d.get("external_link") or ""
        if d.get("status") != "sent" or "tiktok.com/" not in link: continue
        try: sent = calendar.timegm(time.strptime((d.get("sent_at") or "")[:19], "%Y-%m-%dT%H:%M:%S"))
        except Exception: continue
        if now - sent > 7 * 86400: continue
        e = cache.get(p["key"]) or {}
        if e.get("gone") or now - e.get("at", 0) < TT_RECHECK_S: d["tiktok_gone"] = bool(e.get("gone")); continue
        fresh.append((p, link))
    results = []
    stats = {"ok": 0, "gone": 0, "fail": 0, "last_error": None, "at": iso(now)}
    for p, link in fresh[:40]:
        # Buffer stores "https://tiktok.com/@…"; oEmbed only knows the canonical www host.
        canon = re.sub(r"^https?://(?:m\.|vm\.)?tiktok\.com/", "https://www.tiktok.com/", link)
        try:
            with urllib.request.urlopen(urllib.request.Request("https://www.tiktok.com/oembed?" + urllib.parse.urlencode({"url": canon}),
                    headers={"user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36", "accept": "application/json"}), timeout=15) as r:
                ok = r.status == 200 and b"author" in r.read(4000)
                results.append((p, False if ok else None)); stats["ok" if ok else "fail"] += 1
        except urllib.error.HTTPError as e:
            g = e.code in (400, 404); results.append((p, True if g else None)); stats["gone" if g else "fail"] += 1
            if not g: stats["last_error"] = f"HTTP {e.code}"
        except Exception as e: results.append((p, None)); stats["fail"] += 1; stats["last_error"] = f"{type(e).__name__}: {e}"[:120]
    gone = [p for p, g in results if g]
    if len(results) >= 3 and len(gone) > len(results) / 2: gone = []; results = [(p, None) for p, _ in results]  # looks like a block, not deletions
    for p, g in results:
        if g is None: continue
        cache[p["key"]] = {"gone": bool(g) and p in gone, "at": now}
        p["data"]["tiktok_gone"] = cache[p["key"]]["gone"]
    if results: b["tt_check"] = stats  # shown on the channels row so a blocked/broken check is visible
    b["tt_gone"] = dict(list(cache.items())[-500:]); save_buf(b)

def mirror_buffer(c, tok):
    def fail(msg, extra=None): call(c, {"action": "mirror", "kind": "buffer:error", "rows": [{"key": "last", "data": {"error": msg[:300], **(extra or {})}}], "full": True}, tok)
    try: buffer_key(c)
    except Exception as e: return fail(f"buffer.key: {type(e).__name__}")
    sync_key(c)
    wait = refresh_due()
    if wait > 0: return {"ok": True, "skipped": True, "note": f"Buffer refreshed recently; next refresh allowed in {int(wait // 60) + 1} min"}
    if backoff_until():
        bb = load_buf(); msg = f"Buffer API: HTTP 429 (limit {bb.get('window') or '?'}), next attempt after {iso(bb['backoff_until'])}"
        fail(msg, {"retry_at": iso(bb["backoff_until"]), "window": bb.get("window")}); raise BufferRateLimited(msg)
    b = load_buf(); now = time.time(); b["last_refresh_at"] = now; save_buf(b)
    try:
        orgs = b.get("orgs") if now - b.get("orgs_at", 0) < 86400 else None
        if not orgs:
            orgs = [o["id"] for o in gql(c, Q_ORGS)["account"]["organizations"]]; b = load_buf(); b.update({"orgs": orgs, "orgs_at": now}); save_buf(b)
        if now - b.get("fields_at", 0) >= 86400 or b.get("fields_v") != FIELDS_V:
            try: d = gql(c, Q_CHANNEL_FIELDS) or {}; ff = follower_field((d.get("__type") or {}).get("fields")); th = thumb_supported(d)
            except BufferRateLimited: raise
            except Exception: ff, th = None, False
            b = load_buf(); b.update({"follower_field": ff, "thumb_ok": th, "fields_at": now, "fields_v": FIELDS_V}); save_buf(b)
        ff = b.get("follower_field")
        # Metrics are retried once a day after a scope/permission refusal instead of costing a second request on every refresh.
        metrics_ok = not b.get("metrics_note") or now - b.get("metrics_at", 0) >= 86400
        chans, posts = [], []
        metric_note = None if metrics_ok else b.get("metrics_note")
        truncated = False
        for org in orgs:
            try: data = gql(c, org_query(metrics_ok, ff), {"id": org})
            except BufferRateLimited: raise
            except RuntimeError as e:
                if not metrics_ok or not any(w in str(e).lower() for w in ("metric", "insights", "scope", "permission", "authorized")): raise
                metric_note = str(e)[:250]; metrics_ok = False
                b = load_buf(); b.update({"metrics_note": metric_note, "metrics_at": now}); save_buf(b)
                data = gql(c, org_query(False, ff), {"id": org})
            for ch in data.get("channels") or []:
                fv = ch.get(ff) if ff else None
                chans.append({"key": ch["id"], "data": {"name": ch.get("name"), "service": ch.get("service"), "disconnected": ch.get("isDisconnected"), "locked": ch.get("isLocked"), "paused": ch.get("isQueuePaused"),
                    "followers": fv if isinstance(fv, (int, float)) else None,
                    "followers_note": None if ff else "Buffer API не отдаёт число подписчиков для каналов"}})
            for status in POST_STATUSES:
                result = data.get(status) or {}
                truncated = truncated or bool(result.get("pageInfo", {}).get("hasNextPage"))
                for e in result.get("edges") or []:
                    n = e["node"]
                    metrics = [{k: m.get(k) for k in ("type", "name", "value", "unit")} for m in (n.get("metrics") or [])]
                    assets = [{k: v.get(k) for k in ("mimeType", "source", "status")} for v in n.get("assets") or []]
                    posts.append({"key": n["id"], "data": {"channel": n.get("channelId"), "status": n.get("status"), "text": (n.get("text") or "")[:2200], "due_at": n.get("dueAt"), "sent_at": n.get("sentAt"), "external_link": n.get("externalLink"), "error": (n.get("error") or {}).get("message"), "assets": assets, "metrics": metrics, "metrics_updated_at": n.get("metricsUpdatedAt")}})
        if metrics_ok and b.get("metrics_note"): b = load_buf(); b.pop("metrics_note", None); save_buf(b)
        rate = load_buf().get("rate") or {}
        try: tiktok_gone(posts)
        except Exception as e: log("tiktok check:", e)
        tt = load_buf().get("tt_check")
        for ch in chans: ch["data"].update({"metrics_note": metric_note, "truncated": truncated, "rate": rate, "refresh_every_s": BUFFER_REFRESH_S, "tiktok_check": tt})
        call(c, {"action": "mirror", "kind": "buffer:channels", "rows": chans, "full": True}, tok)
        call(c, {"action": "mirror", "kind": "buffer:posts", "rows": posts, "full": True}, tok)
        call(c, {"action": "mirror", "kind": "buffer:error", "rows": [], "full": True}, tok)
        return {"ok": True, "channels": len(chans), "posts": len(posts), "truncated": truncated, "metrics_note": metric_note, "follower_field": ff}
    except BufferRateLimited as e:
        bb = load_buf(); fail(str(e), {"retry_at": iso(bb.get("backoff_until", 0)) if bb.get("backoff_until") else None, "window": bb.get("window")}); raise
    except urllib.error.HTTPError as e:
        fail(f"Buffer API: HTTP {e.code}"); raise RuntimeError(f"Buffer API: HTTP {e.code}") from None
    except Exception as e:
        fail(f"{type(e).__name__}: {e}"); raise

def op_buffer_draft(c, a, cmd_id, st):
    """Pre-submit barrier: persist 'submitting' before the POST. If we crash or time out after that, the outcome is
    unknown and we never resubmit automatically — the user must check Buffer and click again (new command)."""
    if not re.fullmatch(r"[a-f0-9]{24}", a["channel_id"]) or not a["video_url"].startswith("https://"): raise RuntimeError("bad draft args")
    sub = st.setdefault("submitting", {})
    if cmd_id in sub: raise RuntimeError("ambiguous: earlier submit had no confirmed result; check Buffer drafts before retrying")
    sub[cmd_id] = time.time(); save_state(st)
    inp = {"channelId": a["channel_id"], "text": a["text"], "schedulingType": "automatic", "mode": "addToQueue",
           "saveToDraft": True, "assets": [{"video": {"url": a["video_url"]}}]}
    th = a.get("thumbnail_offset_ms")
    if load_buf().get("thumb_ok") and isinstance(th, int) and not isinstance(th, bool) and 0 < th <= 600000:
        inp["assets"][0]["video"]["metadata"] = {"thumbnailOffset": th}  # TikTok cover frame
    else: th = None
    if a.get("mode") == "publish": inp.update({"mode": "shareNow", "saveToDraft": False})
    elif a.get("mode") == "schedule": inp.update({"mode": "customScheduled", "saveToDraft": False, "dueAt": a["due_at"]})
    elif a.get("mode") == "queue": inp.update({"mode": "addToQueue", "saveToDraft": False})  # Buffer picks its next posting slot
    try: data = gql(c, M_DRAFT, {"input": inp}, timeout=45)
    except BufferRateLimited as e: sub.pop(cmd_id, None); save_state(st); raise RuntimeError(f"Buffer rejected: {e}") from None  # 429 = not accepted
    except urllib.error.HTTPError as e:
        if 400 <= e.code < 500: sub.pop(cmd_id, None); save_state(st); raise RuntimeError(f"Buffer rejected: HTTP {e.code}") from None
        raise RuntimeError(f"ambiguous: HTTP {e.code}; check Buffer drafts before retrying") from None
    except RuntimeError as e: raise RuntimeError("ambiguous: Buffer GraphQL result unconfirmed; check Buffer before retrying") from None
    except Exception as e: raise RuntimeError(f"ambiguous: {type(e).__name__}; check Buffer drafts before retrying") from None
    r = data["createPost"]
    if r.get("message"): sub.pop(cmd_id, None); save_state(st); raise RuntimeError("Buffer: " + r["message"][:200])  # definite rejection
    return {"post_id": r["post"]["id"], "draft": inp["saveToDraft"], "submission": a.get("mode", "draft"), "publication_confirmed": False, "thumbnail_offset_ms": th}

def op_ready_post(c, a, cmd_id, st):
    if a.get("authorized_channel_id") != a.get("channel_id") or a.get("mode") not in ("draft", "schedule", "publish", "queue"):
        raise RuntimeError("explicit account authorization required")
    if a["mode"] == "schedule":
        from datetime import datetime, timezone
        if datetime.fromisoformat(a.get("due_at", "").replace("Z", "+00:00")) <= datetime.now(timezone.utc): raise RuntimeError("schedule time expired")
    ch = gql(c, Q_CHANNEL, {"id": a["channel_id"]})["channel"]
    if not ch or ch.get("id") != a["channel_id"] or ch.get("service") != "tiktok" or ch.get("isDisconnected") is not False or ch.get("isLocked") is not False:
        raise RuntimeError("TikTok account disconnected, locked or unavailable")
    return op_buffer_draft(c, a, cmd_id, st)

def op_check_post(c, a, tok):
    if not re.fullmatch(r"[a-f0-9]{24}", a.get("post_id", "")): raise RuntimeError("invalid Buffer post ID")
    cache = load_buf().get("checks", {}); hit = cache.get(a["post_id"])
    if hit and time.time() - hit["t"] < BUFFER_MIN_GAP_S: return {**hit["r"], "cached": True}  # repeated status checks cost nothing
    n = gql(c, "query Status($id: PostId!) { post(input: {id: $id}) { id status channelId text dueAt sentAt externalLink error { message } } }", {"id": a["post_id"]})["post"]
    if not n: raise RuntimeError("Buffer post not found")
    data = {"channel": n.get("channelId"), "status": n.get("status"), "text": (n.get("text") or "")[:2200], "due_at": n.get("dueAt"), "sent_at": n.get("sentAt"), "external_link": n.get("externalLink"), "error": (n.get("error") or {}).get("message")}
    # Return the actual status without replacing cached metrics/assets with a partial lookup.
    r = {"post_id": n["id"], **data, "checked_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    b = load_buf(); checks = {k: v for k, v in b.get("checks", {}).items() if time.time() - v["t"] < BUFFER_MIN_GAP_S}
    checks[n["id"]] = {"t": time.time(), "r": r}; b["checks"] = checks; save_buf(b)
    return r

# ---------- clip packaging: vertical layout (webcam top / game bottom) + burned captions, rendered with local ffmpeg ----------
PACK_MAX_IN = 300 * 1024 * 1024
# Storage's edge rejects non-browser user agents (Cloudflare 1010), as seen with the recorder's urllib default.
PACK_UA = "Mozilla/5.0 (X11; Linux x86_64) inverk-agent"
CAM_H, GAME_H = 700, 1220  # 1080 wide; CAM_H + GAME_H = 1920
pack_q = queue.Queue(); pack_busy = set(); pack_lock = threading.Lock()

def ffmpeg_info():
    exe = shutil.which("ffmpeg")
    if not exe: return {"ffmpeg": False, "libass": False}
    try: libass = " subtitles " in subprocess.run([exe, "-hide_banner", "-filters"], capture_output=True, text=True, timeout=20).stdout
    except Exception: libass = False
    return {"ffmpeg": True, "libass": libass}
FF_INFO = None

# Brand fonts for package titles/captions (Montserrat, OFL), fetched once from the app into the agent's state dir and
# passed to libass via fontsdir — no system font install or fontconfig cache needed.
FONT_FILES = ("InverkMontserrat-Black.ttf", "InverkMontserrat-ExtraBold.ttf")
FONT_DIR = os.path.join(STATE_DIR, "fonts")

def ensure_fonts(c):
    try:
        os.makedirs(FONT_DIR, exist_ok=True)
        for name in FONT_FILES:
            p = os.path.join(FONT_DIR, name)
            if os.path.exists(p) and os.path.getsize(p) > 50_000: continue
            url = c["server"].rstrip("/") + "/fonts/" + name
            with urllib.request.urlopen(urllib.request.Request(url, headers={"user-agent": PACK_UA}), timeout=60) as r: data = r.read(2_000_000)
            if not data.startswith((b"\x00\x01\x00\x00", b"OTTO", b"true")): raise RuntimeError("not a font")
            with open(p + ".tmp", "wb") as f: f.write(data)
            os.replace(p + ".tmp", p)
        return True
    except Exception as e:
        log("fonts:", e); return False

def fonts_ready():
    return all(os.path.exists(os.path.join(FONT_DIR, n)) for n in FONT_FILES)

def _box(b):
    if b is None: return None
    if not (isinstance(b, list) and len(b) == 4 and all(isinstance(v, (int, float)) for v in b)): raise RuntimeError("bad layout box")
    x, y, w, h = (float(v) for v in b)
    if not (0 <= x < 1 and 0 <= y < 1 and 0.03 <= w <= 1 and 0.03 <= h <= 1 and x + w <= 1.001 and y + h <= 1.001): raise RuntimeError("layout box out of range")
    return x, y, w, h

def _crop(b):
    x, y, w, h = b
    return f"crop=trunc(iw*{w:.4f}/2)*2:trunc(ih*{h:.4f}/2)*2:trunc(iw*{x:.4f}/2)*2:trunc(ih*{y:.4f}/2)*2"

def pack_filter(src_kind, cam, game, subs, fx=0.5):
    """16:9 frame [f] → 1080x1920. src_kind 'vertical' = an old blurred-band clip: take the centered 16:9 band first."""
    pre = "crop=iw:trunc(iw*9/32)*2:0:trunc((ih-iw*9/16)/4)*2," if src_kind == "vertical" else ""
    sub = (",subtitles=filename=pack.ass" + (f":fontsdir={FONT_DIR}" if fonts_ready() else "")) if subs else ""
    if cam:
        return (f"[0:v]{pre}setsar=1,split=2[f1][f2];"
                f"[f1]{_crop(cam)},scale={1080}:{CAM_H}:force_original_aspect_ratio=increase,crop=1080:{CAM_H}[top];"
                f"[f2]{_crop(game)},scale=1080:{GAME_H}:force_original_aspect_ratio=increase,crop=1080:{GAME_H}:(iw-1080)*{fx:.3f}:(ih-{GAME_H})/2[bot];"
                f"[top][bot]vstack=inputs=2{sub},format=yuv420p[v]")
    return (f"[0:v]{pre}setsar=1,split=2[f1][f2];"
            "[f1]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=24:2,eq=brightness=-0.12[bg];"
            f"[f2]{_crop(game)},crop=w='min(iw,ih)':h='min(iw,ih)':x='(iw-min(iw,ih))*{fx:.3f}':y='(ih-min(iw,ih))/2',scale=1080:1080[fg];"
            f"[bg][fg]overlay=0:420{sub},format=yuv420p[v]")

def _download(url, path):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"user-agent": PACK_UA}), timeout=120) as r, open(path, "wb") as f:
        n = 0
        while True:
            chunk = r.read(1 << 20)
            if not chunk: break
            n += len(chunk)
            if n > PACK_MAX_IN: raise RuntimeError("source too large")
            f.write(chunk)
    return n

def pack_render(a):
    if not a["src_url"].startswith("https://") or not a["upload_url"].startswith("https://"): raise RuntimeError("bad urls")
    if a.get("src_kind") not in ("vertical", "master"): raise RuntimeError("bad src_kind")
    cam, game = _box(a.get("cam")), _box(a.get("game")) or (0.0, 0.0, 1.0, 1.0)
    fx = float(a.get("game_fx", 0.5))
    if not 0 <= fx <= 1: raise RuntimeError("bad game_fx")
    ff = shutil.which("ffmpeg")
    if not ff: raise RuntimeError("ffmpeg not installed on VPS: sudo apt-get install -y ffmpeg")
    with tempfile.TemporaryDirectory(prefix="inverk-pack-") as t:
        src = os.path.join(t, "src.mp4"); out = os.path.join(t, "out.mp4")
        size = _download(a["src_url"], src)
        subs = bool(a.get("ass"))
        if subs:
            with open(os.path.join(t, "pack.ass"), "w", encoding="utf-8") as f: f.write(a["ass"])
        # Smart start/end chosen by the server (captions already re-timed to the trimmed clip).
        ss = float(a.get("trim_start") or 0); td = a.get("trim_dur")
        if not 0 <= ss <= 600 or (td is not None and not 1 <= float(td) <= 600): raise RuntimeError("bad trim")
        trim_in = ["-ss", f"{ss:.2f}"] if ss > 0 else []
        trim_out = ["-t", f"{float(td):.2f}"] if td is not None else []
        cmd = [ff, "-hide_banner", "-loglevel", "error", "-y", *trim_in, "-i", "src.mp4", *trim_out, "-filter_complex", pack_filter(a["src_kind"], cam, game, subs, fx),
               "-map", "[v]", "-map", "0:a:0?", "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-r", "30",
               "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", "out.mp4"]
        t0 = time.time()
        r = subprocess.run(cmd, cwd=t, capture_output=True, timeout=900)
        if r.returncode: raise RuntimeError("ffmpeg: " + r.stderr.decode("utf-8", "replace")[-300:])
        with open(out, "rb") as f: data = f.read()
        req = urllib.request.Request(a["upload_url"], data=data, method="PUT", headers={"content-type": "video/mp4", "x-upsert": "true", "user-agent": PACK_UA})
        try:
            with urllib.request.urlopen(req, timeout=300) as resp: resp.read()
        except urllib.error.HTTPError as e:
            raise RuntimeError(f"upload HTTP {e.code}: " + re.sub(r"token=[^&\s]+", "token=***", e.read()[:150].decode("utf-8", "replace"))) from None
        res = {"bytes": len(data), "src_bytes": size, "render_s": round(time.time() - t0, 1), "layout": "cam" if cam else "game", "captions": subs, "trim": [ss, td]}
        if str(a.get("sheet_upload_url", "")).startswith("https://"):
            # Contact sheet for the server's content-safety check: up to 48 evenly spaced frames of the finished video.
            try: res["sheet_bytes"] = pack_sheet(ff, t, a["sheet_upload_url"])
            except Exception as e: res["sheet_error"] = f"{type(e).__name__}: {e}"[:200]
        return res

SHEET_COLS, SHEET_ROWS = 6, 8

def pack_sheet(ff, t, url):
    dur = 60.0
    probe = shutil.which("ffprobe")
    if probe:
        try: dur = float(subprocess.run([probe, "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", "out.mp4"], cwd=t, capture_output=True, text=True, timeout=30).stdout.strip() or 60)
        except Exception: dur = 60.0
    n = SHEET_COLS * SHEET_ROWS
    fps = max(n / max(dur, 1.0), 0.05)
    vf = f"fps={fps:.4f},scale=240:427,tile={SHEET_COLS}x{SHEET_ROWS}"
    r = subprocess.run([ff, "-hide_banner", "-loglevel", "error", "-y", "-i", "out.mp4", "-vf", vf, "-frames:v", "1", "-q:v", "5", "sheet.jpg"], cwd=t, capture_output=True, timeout=300)
    if r.returncode: raise RuntimeError("ffmpeg sheet: " + r.stderr.decode("utf-8", "replace")[-200:])
    with open(os.path.join(t, "sheet.jpg"), "rb") as f: data = f.read()
    req = urllib.request.Request(url, data=data, method="PUT", headers={"content-type": "image/jpeg", "x-upsert": "true", "user-agent": PACK_UA})
    try:
        with urllib.request.urlopen(req, timeout=120) as resp: resp.read()
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"sheet upload HTTP {e.code}") from None
    return len(data)

def pack_worker(c, tok):
    """One render at a time in the background so heartbeats and other commands keep flowing during ffmpeg."""
    while True:
        cmd = pack_q.get()
        try: out = {"status": "done", "result": pack_render(cmd.get("args") or {})}
        except Exception as e: out = {"status": "failed", "error": f"{type(e).__name__}: {e}"[:400]}
        for _ in range(3):
            try: call(c, {"action": "result", "id": cmd["id"], **out}, tok); break
            except Exception: time.sleep(10)
        with pack_lock: pack_busy.discard(cmd["id"])

# ---------- loop ----------
# ---------- YouTube (own Data API project; owner 2026-11-30) ----------
# The OAuth client file and every channel's refresh token stay on this VPS (like buffer.key); the server only ever sees
# channel ids/titles, the device-flow user code and video stats. Connect = Google device flow ("TVs and Limited Input
# devices" client, scope youtube): the owner types the code on google.com/device and picks the channel.
YT_SCOPE = "https://www.googleapis.com/auth/youtube"
YT_TOKEN_URL = "https://oauth2.googleapis.com/token"
YT_API = "https://www.googleapis.com/youtube/v3"
YT_REFRESH_S = int(os.environ.get("INVERK_YT_REFRESH_S", "10800"))
YT_CHANNEL = re.compile(r"^UC[\w-]{22}$")
yt_q = queue.Queue(); yt_busy = set(); yt_lock = threading.Lock(); _yt_tokens = {}

def yt_client(c):
    p = c.get("youtube_client") or os.path.join(CONF_DIR, "youtube_client.json")
    try:
        with open(p) as f: d = json.load(f)
    except Exception: return None
    for v in [d, *[x for x in d.values() if isinstance(x, dict)]]:
        if isinstance(v, dict) and v.get("client_id") and v.get("client_secret"): return {"client_id": v["client_id"], "client_secret": v["client_secret"]}
    return None

def load_yt():
    try:
        with open(os.path.join(STATE_DIR, "youtube.json")) as f: return json.load(f)
    except Exception: return {"channels": {}, "videos": {}}
def save_yt(y):
    os.makedirs(STATE_DIR, exist_ok=True); p = os.path.join(STATE_DIR, "youtube.json.tmp")
    y["videos"] = dict(list(y.get("videos", {}).items())[-400:])
    with open(p, "w") as f: json.dump(y, f)
    os.chmod(p, 0o600); os.replace(p, os.path.join(STATE_DIR, "youtube.json"))

def _form(url, data, timeout=30):
    req = urllib.request.Request(url, data=urllib.parse.urlencode(data).encode(), method="POST", headers={"content-type": "application/x-www-form-urlencoded"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r: return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try: return json.loads(e.read() or b"{}") | {"_http": e.code}
        except Exception: return {"error": f"HTTP {e.code}", "_http": e.code}

def yt_access(c, cid):
    tok, exp = _yt_tokens.get(cid, (None, 0))
    if tok and exp > time.time() + 60: return tok
    cl = yt_client(c); ch = load_yt()["channels"].get(cid)
    if not cl or not ch: raise RuntimeError("YouTube channel not connected on this VPS")
    r = _form(YT_TOKEN_URL, {"client_id": cl["client_id"], "client_secret": cl["client_secret"], "refresh_token": ch["refresh_token"], "grant_type": "refresh_token"})
    if not r.get("access_token"):
        if r.get("error") == "invalid_grant":  # revoked or expired (e.g. consent screen left in Testing): reconnect needed
            y = load_yt(); y["channels"].get(cid, {})["error"] = "Доступ отозван или истёк — подключите канал заново"; save_yt(y)
        raise RuntimeError("YouTube token: " + str(r.get("error_description") or r.get("error") or "no access token")[:160])
    _yt_tokens[cid] = (r["access_token"], time.time() + int(r.get("expires_in", 3600)))
    return r["access_token"]

def yt_get(tok, path, params):
    req = urllib.request.Request(f"{YT_API}/{path}?{urllib.parse.urlencode(params)}", headers={"authorization": "Bearer " + tok})
    with urllib.request.urlopen(req, timeout=30) as r: return json.loads(r.read() or b"{}")

def yt_mirror_auth(c, tok, data): call(c, {"action": "mirror", "kind": "youtube:auth", "rows": [{"key": "last", "data": data}], "full": True}, tok)

def op_yt_connect(c, tok):
    cl = yt_client(c)
    if not cl: raise RuntimeError("Нет файла /etc/inverk-agent/youtube_client.json (OAuth client «TVs and Limited Input devices»)")
    r = _form("https://oauth2.googleapis.com/device/code", {"client_id": cl["client_id"], "scope": YT_SCOPE})
    if not r.get("device_code"): raise RuntimeError("Google device code: " + str(r.get("error_description") or r.get("error") or r)[:200])
    pub = {"status": "pending", "user_code": r["user_code"], "verification_url": r.get("verification_url") or r.get("verification_uri") or "https://www.google.com/device",
           "expires_at": iso(time.time() + int(r.get("expires_in", 1800)))}
    yt_mirror_auth(c, tok, pub)
    threading.Thread(target=yt_poll_device, args=(c, tok, cl, r["device_code"], int(r.get("interval", 5)), time.time() + int(r.get("expires_in", 1800)), pub), daemon=True).start()
    return pub

def yt_poll_device(c, tok, cl, device_code, interval, deadline, pub):
    while time.time() < deadline:
        time.sleep(interval)
        r = _form(YT_TOKEN_URL, {"client_id": cl["client_id"], "client_secret": cl["client_secret"], "device_code": device_code, "grant_type": "urn:ietf:params:oauth:grant-type:device_code"})
        err = r.get("error")
        if err == "authorization_pending": continue
        if err == "slow_down": interval += 5; continue
        if err or not r.get("refresh_token"):
            yt_mirror_auth(c, tok, {**pub, "status": "error", "error": str(r.get("error_description") or err or "нет refresh token")[:200]}); return
        try:
            items = yt_get(r["access_token"], "channels", {"part": "snippet", "mine": "true"}).get("items") or []
            if not items: raise RuntimeError("у этого аккаунта нет YouTube-канала")
            ch = items[0]; cid = ch["id"]
            y = load_yt(); y["channels"][cid] = {"title": ch["snippet"]["title"], "refresh_token": r["refresh_token"], "connected_at": iso(time.time())}; save_yt(y)
            _yt_tokens[cid] = (r["access_token"], time.time() + int(r.get("expires_in", 3600)))
            yt_mirror_auth(c, tok, {"status": "done", "channel_id": cid, "title": ch["snippet"]["title"], "at": iso(time.time())})
            mirror_youtube(c, tok)
        except Exception as e:
            yt_mirror_auth(c, tok, {**pub, "status": "error", "error": f"{type(e).__name__}: {e}"[:200]})
        return
    yt_mirror_auth(c, tok, {**pub, "status": "expired"})

def op_yt_disconnect(c, tok, a):
    y = load_yt(); ch = y["channels"].pop(a["channel_id"], None); save_yt(y); _yt_tokens.pop(a["channel_id"], None)
    if ch:
        try: _form("https://oauth2.googleapis.com/revoke", {"token": ch["refresh_token"]}, timeout=15)
        except Exception: pass
    mirror_youtube(c, tok)
    return {"removed": bool(ch)}

def op_yt_upload(c, a, cmd_id, st):
    """Same barrier rule as Buffer: 'submitting' is saved before the upload; a crash after it is ambiguous and never
    retried automatically. A rejected start (quota, auth, bad metadata) is definite and frees the clip."""
    cid = a["channel_id"]
    if not YT_CHANNEL.match(cid) or not a["video_url"].startswith("https://") or a.get("privacy") not in ("private", "unlisted", "public"): raise RuntimeError("bad upload args")
    sub = st.setdefault("submitting", {})
    if cmd_id in sub: raise RuntimeError("ambiguous: earlier upload had no confirmed result; check YouTube Studio before retrying")
    acc = yt_access(c, cid)
    t = tempfile.mkdtemp(prefix="inverk-yt-")
    try:
        path = os.path.join(t, "clip.mp4"); size = _download(a["video_url"], path)
        meta = {"snippet": {"title": a["title"][:100], "description": a.get("description", "")[:5000], "tags": a.get("tags", [])[:30], "categoryId": a.get("category_id", "20")},
                "status": {"privacyStatus": a["privacy"], "selfDeclaredMadeForKids": False}}
        start = urllib.request.Request("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", data=json.dumps(meta).encode(), method="POST",
            headers={"authorization": "Bearer " + acc, "content-type": "application/json; charset=UTF-8", "x-upload-content-length": str(size), "x-upload-content-type": "video/mp4"})
        try:
            with urllib.request.urlopen(start, timeout=30) as r: loc = r.headers.get("location")
        except urllib.error.HTTPError as e:
            body = e.read()[:400].decode("utf-8", "replace")
            raise RuntimeError(f"YouTube rejected: HTTP {e.code} " + ("quota exceeded" if "quota" in body.lower() else body[:200])) from None
        if not loc: raise RuntimeError("YouTube rejected: no upload session")
        sub[cmd_id] = time.time(); save_state(st)
        with open(path, "rb") as f: data = f.read()
        put = urllib.request.Request(loc, data=data, method="PUT", headers={"content-type": "video/mp4", "content-length": str(size)})
        try:
            with urllib.request.urlopen(put, timeout=600) as r: v = json.loads(r.read() or b"{}")
        except urllib.error.HTTPError as e:
            if 400 <= e.code < 500 and e.code not in (408, 429): sub.pop(cmd_id, None); save_state(st); raise RuntimeError(f"YouTube rejected upload: HTTP {e.code}") from None
            raise RuntimeError(f"ambiguous: upload HTTP {e.code}; check YouTube Studio before retrying") from None
        except Exception as e:
            raise RuntimeError(f"ambiguous: {type(e).__name__} during upload; check YouTube Studio before retrying") from None
        vid = v.get("id")
        if not vid: raise RuntimeError("ambiguous: upload finished without a video id; check YouTube Studio")
        y = load_yt(); y.setdefault("videos", {})[vid] = {"channel": cid, "at": iso(time.time()), "job_id": a.get("job_id")}; save_yt(y)
        return {"video_id": vid, "url": f"https://youtube.com/shorts/{vid}", "privacy": (v.get("status") or {}).get("privacyStatus"), "channel_id": cid}
    finally: shutil.rmtree(t, ignore_errors=True)

def mirror_youtube(c, tok):
    y = load_yt(); rows = []
    for cid, ch in y["channels"].items():
        d = {"title": ch.get("title"), "connected_at": ch.get("connected_at"), "error": ch.get("error")}
        try:
            it = (yt_get(yt_access(c, cid), "channels", {"part": "statistics", "id": cid}).get("items") or [{}])[0].get("statistics") or {}
            d.update({"subscribers": int(it.get("subscriberCount", 0) or 0), "views": int(it.get("viewCount", 0) or 0), "videos": int(it.get("videoCount", 0) or 0)})
        except Exception as e: d["error"] = d.get("error") or f"{type(e).__name__}: {e}"[:160]
        rows.append({"key": cid, "data": d})
    call(c, {"action": "mirror", "kind": "youtube:channels", "rows": rows, "full": True}, tok)
    vids = list(y.get("videos", {}).items())[-200:]; vrows = []
    for cid in {v["channel"] for _, v in vids}:
        ids = [k for k, v in vids if v["channel"] == cid]
        for i in range(0, len(ids), 50):
            try: items = yt_get(yt_access(c, cid), "videos", {"part": "statistics,status,snippet", "id": ",".join(ids[i:i + 50])}).get("items") or []
            except Exception: continue
            for it in items:
                s_ = it.get("statistics") or {}; stt = it.get("status") or {}
                vrows.append({"key": it["id"], "data": {"channel": cid, "title": (it.get("snippet") or {}).get("title"), "published_at": (it.get("snippet") or {}).get("publishedAt"),
                    "privacy": stt.get("privacyStatus"), "upload_status": stt.get("uploadStatus"), "views": int(s_.get("viewCount", 0) or 0), "likes": int(s_.get("likeCount", 0) or 0),
                    "comments": int(s_.get("commentCount", 0) or 0), "job_id": y["videos"][it["id"]].get("job_id")}})
    if vrows: call(c, {"action": "mirror", "kind": "youtube:videos", "rows": vrows}, tok)
    y = load_yt(); y["last_refresh_at"] = time.time(); save_yt(y)
    return {"channels": len(rows), "videos": len(vrows)}

def yt_worker(c, tok):
    """Uploads run off the heartbeat loop (a 30 MB upload can take a minute on a slow uplink)."""
    while True:
        cmd = yt_q.get(); st = load_state()
        if cmd["id"] in st["done"]: out = st["done"][cmd["id"]]
        else:
            try: out = {"status": "done", "result": op_yt_upload(c, cmd.get("args") or {}, cmd["id"], st)}
            except Exception as e: out = {"status": "failed", "error": f"{type(e).__name__}: {e}"[:400]}
            st = load_state(); st["done"][cmd["id"]] = out; save_state(st)
        for _ in range(3):
            try: call(c, {"action": "result", "id": cmd["id"], **out}, tok); break
            except Exception: time.sleep(10)
        with yt_lock: yt_busy.discard(cmd["id"])


def op_delete_post(c, a):
    """Withdraw a still-queued post the server's autopost created (owner 👎 or failed safety after queueing)."""
    pid = a.get("post_id", "")
    if not re.match(r"^[a-f0-9]{24}$", pid): raise RuntimeError("bad post id")
    r = gql(c, "mutation($input: DeletePostInput!) { deletePost(input: $input) { __typename ... on DeletePostSuccess { id } ... on MutationError { message } } }", {"input": {"id": pid}})
    d = (r or {}).get("deletePost") or {}
    if d.get("__typename") != "DeletePostSuccess": raise RuntimeError("Buffer: " + str(d.get("message") or d)[:200])
    return {"deleted": d.get("id") or pid}


def run_op(c, tok, cmd, st):
    if cmd["id"] in st["done"]: return st["done"][cmd["id"]]  # already executed: report the same outcome again
    op, a = cmd["op"], cmd.get("args") or {}
    try:
        if op not in OPS: raise RuntimeError("op not allowlisted")
        if op == "reddit.add": r = op_reddit_add(c, a); mirror_db(c, tok)
        elif op == "collect.set": r = op_collect_set(c, a); mirror_db(c, tok)
        elif op in ("buffer.create_draft", "buffer.ready_post"):
            r = op_ready_post(c, a, cmd["id"], st) if op == "buffer.ready_post" else op_buffer_draft(c, a, cmd["id"], st)
            # Persist confirmed mutation before the optional refresh: a refresh failure is not a failed submit.
            st["done"][cmd["id"]] = {"status": "done", "result": r}; save_state(st)
            try: mirror_buffer(c, tok)
            except Exception: r["refresh_error"] = "Buffer refresh unavailable; check actual post status later"
        elif op == "service.restart": r = op_restart(c, a)
        elif op == "sync.now": r = mirror_db(c, tok)
        elif op == "buffer.refresh": r = mirror_buffer(c, tok)
        elif op == "buffer.check_post": r = op_check_post(c, a, tok)
        elif op == "buffer.delete_post": r = op_delete_post(c, a)
        elif op == "youtube.connect": r = op_yt_connect(c, tok)
        elif op == "youtube.disconnect": r = op_yt_disconnect(c, tok, a)
        elif op == "youtube.refresh": r = mirror_youtube(c, tok)
        out = {"status": "done", "result": r}
    except Exception as e: out = {"status": "failed", "error": f"{type(e).__name__}: {e}"[:400]}
    st["done"][cmd["id"]] = out; save_state(st); return out

def main_loop():
    c = conf(); tok = token()
    if not tok: sys.exit("not paired: run  inverk-agent pair <CODE>")
    st = load_state(); last_ts = st.get("last_server_ts"); next_db = 0; mtime = None
    next_buf = load_buf().get("last_refresh_at", 0) + BUFFER_REFRESH_S  # a restart never forces an extra Buffer call
    log("agent", VERSION, "->", c["server"])
    threading.Thread(target=pack_worker, args=(c, tok), daemon=True).start()
    threading.Thread(target=yt_worker, args=(c, tok), daemon=True).start()
    while True:
        t0 = time.time()
        try:
            global FF_INFO
            if FF_INFO is None: FF_INFO = {**ffmpeg_info(), "fonts": ensure_fonts(c)}
            elif not FF_INFO.get("fonts") and time.time() % 3600 < 35: FF_INFO["fonts"] = ensure_fonts(c)
            info = {"db": os.path.exists(c["db"]), "buffer_key": os.path.exists(c["buffer_key"]), "youtube_client": yt_client(c) is not None, "youtube_channels": len(load_yt()["channels"]), "host": os.uname().nodename, **FF_INFO, "pack_queue": pack_q.qsize() + len(pack_busy)}
            r = call(c, {"action": "heartbeat", "version": VERSION, "last_server_ts": last_ts, "services": services(c), "info": info}, tok)
            last_ts = r.get("server_ts"); st["last_server_ts"] = last_ts; save_state(st)
            for cmd in r.get("commands", []):
                if cmd.get("op") == "pack.render":
                    with pack_lock:
                        if cmd["id"] in pack_busy: continue  # already queued/rendering (server resends after 2 min)
                        pack_busy.add(cmd["id"])
                    pack_q.put(cmd); continue
                if cmd.get("op") == "youtube.upload":
                    with yt_lock:
                        if cmd["id"] in yt_busy: continue
                        yt_busy.add(cmd["id"])
                    yt_q.put(cmd); continue
                out = run_op(c, tok, cmd, st); call(c, {"action": "result", "id": cmd["id"], **out}, tok)
            m = os.path.getmtime(c["db"]) if os.path.exists(c["db"]) else None
            if time.time() >= next_db or m != mtime: mirror_db(c, tok); mtime = m; next_db = time.time() + 300
            y = load_yt()
            if y["channels"] and time.time() - y.get("last_refresh_at", 0) >= YT_REFRESH_S:
                y["last_refresh_at"] = time.time(); save_yt(y)  # first: a failing refresh never retries every 30 s
                try: mirror_youtube(c, tok)
                except Exception as e: log("youtube:", e)
            if time.time() >= next_buf:
                next_buf = time.time() + BUFFER_REFRESH_S  # set first: a failing refresh must not retry every 30 s
                try: sync_key(c)
                except Exception: pass
                if not backoff_until():
                    try: mirror_buffer(c, tok)
                    except Exception as e: log("buffer:", e)
        except RuntimeError as e:
            log("server:", e)
            if str(e).startswith("HTTP 401"): sys.exit("token revoked; pair again")
        except Exception as e: log("error:", type(e).__name__, e)
        time.sleep(max(1, 30 - (time.time() - t0)))

def pair(code):
    c = conf(); r = call(c, {"action": "pair", "code": code, "name": os.uname().nodename, "version": VERSION})
    os.makedirs(CONF_DIR, exist_ok=True); p = os.path.join(CONF_DIR, "token")
    fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f: f.write(r["token"])
    print("paired, agent id", r["agent_id"])

if __name__ == "__main__":
    if len(sys.argv) >= 3 and sys.argv[1] == "pair": pair(sys.argv[2])
    elif len(sys.argv) >= 2 and sys.argv[1] == "status": print(json.dumps(services(conf()), indent=1))
    else: main_loop()
