"""Offline Buffer contract tests only: never contact Buffer or publish a real post."""
import importlib.util, os, tempfile, unittest
from unittest.mock import patch
spec = importlib.util.spec_from_file_location("agent", os.path.join(os.path.dirname(__file__), "../../public/vps/inverk_agent.py"))
A = importlib.util.module_from_spec(spec); spec.loader.exec_module(A)
CHANNEL = "6b00651cece6dfde5f33640c"

class TikTok(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.saved = A.STATE_DIR; A.STATE_DIR = self.temp.name
        self.args = {"job_id": "22222222-2222-4222-8222-222222222222", "channel_id": CHANNEL, "authorized_channel_id": CHANNEL, "text": "ready", "video_url": "https://example.org/clip.mp4", "mode": "publish"}
    def tearDown(self): A.STATE_DIR = self.saved; self.temp.cleanup()
    def test_explicit_account_and_connected_tiktok(self):
        with patch.object(A, "gql") as gql:
            with self.assertRaises(RuntimeError): A.op_ready_post({}, {**self.args, "authorized_channel_id": "other"}, "1", {"done": {}})
            gql.assert_not_called()
        with patch.object(A, "gql", return_value={"channel": {"id": CHANNEL, "service": "tiktok", "isDisconnected": True, "isLocked": False}}) as gql:
            with self.assertRaises(RuntimeError): A.op_ready_post({}, self.args, "1", {"done": {}})
            self.assertEqual(gql.call_count, 1)
    def test_publish_schedule_and_draft_modes(self):
        for mode, expected in [("publish", "shareNow"), ("schedule", "customScheduled"), ("draft", "addToQueue"), ("queue", "addToQueue")]:
            inputs = []
            def gql(c, q, v=None, timeout=30):
                if q == A.Q_CHANNEL: return {"channel": {"id": CHANNEL, "service": "tiktok", "isDisconnected": False, "isLocked": False}}
                inputs.append(v["input"]); return {"createPost": {"post": {"id": "p1"}}}
            with patch.object(A, "gql", side_effect=gql):
                r = A.op_ready_post({}, {**self.args, "mode": mode, "due_at": "2099-01-01T00:00:00Z"}, mode, {"done": {}})
            self.assertEqual(inputs[0]["mode"], expected); self.assertEqual(inputs[0]["saveToDraft"], mode == "draft")
            self.assertFalse(r["publication_confirmed"])
    def test_cover_offset_only_when_schema_supports_it(self):
        self.assertTrue(A.thumb_supported({"va": {"inputFields": [{"name": "url"}, {"name": "metadata"}]}, "vm": {"inputFields": [{"name": "thumbnailOffset"}]}}))
        self.assertFalse(A.thumb_supported({"va": {"inputFields": [{"name": "url"}]}, "vm": None}))
        for ok, expect in [(True, {"thumbnailOffset": 4200}), (False, None)]:
            b = A.load_buf(); b["thumb_ok"] = ok; A.save_buf(b); inputs = []
            with patch.object(A, "gql", side_effect=lambda c, q, v=None, timeout=30: inputs.append(v["input"]) or {"createPost": {"post": {"id": "p1"}}}):
                r = A.op_buffer_draft({}, {**self.args, "mode": "queue", "thumbnail_offset_ms": 4200}, f"c{ok}", {"done": {}})
            self.assertEqual(inputs[0]["assets"][0]["video"].get("metadata"), expect); self.assertEqual(r["thumbnail_offset_ms"], 4200 if ok else None)
    def test_timeout_barrier_survives_restart(self):
        with patch.object(A, "gql", side_effect=TimeoutError):
            with self.assertRaisesRegex(RuntimeError, "ambiguous"): A.op_buffer_draft({}, self.args, "timeout", {"done": {}})
        with patch.object(A, "gql") as gql:
            with self.assertRaisesRegex(RuntimeError, "ambiguous"): A.op_buffer_draft({}, self.args, "timeout", A.load_state())
            gql.assert_not_called()
    def test_real_metrics_only_and_statuses_mirrored(self):
        mirror, queries = {}, []
        def gql(c, q, v=None, timeout=30):
            queries.append(q)
            if q == A.Q_ORGS: return {"account": {"organizations": [{"id": "o1"}]}}
            if q == A.Q_CHANNEL_FIELDS: return {"__type": {"fields": [{"name": "id", "type": {"kind": "SCALAR", "name": "ChannelId"}}]}}
            post = lambda s: {"edges": [{"node": {"id": s, "status": s, "channelId": CHANNEL, "metrics": [{"type": "views", "name": "Views", "value": 123, "unit": "count"}], "unexpected_secret": "never mirror"}}], "pageInfo": {"hasNextPage": False}}
            return {"channels": [{"id": CHANNEL, "service": "tiktok", "name": "test"}], **{s: post(s) for s in A.POST_STATUSES}}
        def call(c, b, tok): mirror[b["kind"]] = b["rows"]
        with patch.object(A, "gql", side_effect=gql), patch.object(A, "call", side_effect=call), patch.object(A, "buffer_key", return_value="test"):
            r = A.mirror_buffer({}, "test")
            self.assertEqual(len(queries), 3)  # orgs + field discovery + ONE combined org query
            self.assertTrue(A.mirror_buffer({}, "test").get("skipped"))  # within the 10-min gap: no request at all
            self.assertEqual(len(queries), 3)
            b = A.load_buf(); b["last_refresh_at"] -= A.BUFFER_MIN_GAP_S + 1; A.save_buf(b)
            A.mirror_buffer({}, "test")
            self.assertEqual(len(queries), 4)  # cached orgs/fields: a later refresh costs exactly one request
        self.assertEqual(r["posts"], 3)
        self.assertIsNone(mirror["buffer:channels"][0]["data"]["followers"])
        self.assertIn("не отдаёт", mirror["buffer:channels"][0]["data"]["followers_note"])
        self.assertEqual(mirror["buffer:posts"][0]["data"]["metrics"][0]["value"], 123)
        self.assertNotIn("never mirror", str(mirror))
    def test_follower_field_used_only_when_buffer_exposes_it(self):
        fields = [{"name": "followerCount", "type": {"kind": "NON_NULL", "name": None, "ofType": {"kind": "SCALAR", "name": "Int"}}}]
        self.assertEqual(A.follower_field(fields), "followerCount")
        self.assertIsNone(A.follower_field([{"name": "followers", "type": {"kind": "OBJECT", "name": "Audience"}}]))
        self.assertIn(" followerCount ", A.org_query(True, "followerCount"))
        self.assertNotIn("follower", A.org_query(True, None))
    def test_429_backoff_persists_and_blocks_all_calls(self):
        import urllib.error, io
        headers = {"RateLimit-Reset": "2099-01-01T00:00:00Z"}
        err = urllib.error.HTTPError(A.BUFFER_URL, 429, "rate", headers, io.BytesIO(b'{"errors":[{"extensions":{"window":"30d"}}]}'))
        with patch.object(A.urllib.request, "urlopen", side_effect=err), patch.object(A, "buffer_key", return_value="k"):
            with self.assertRaises(A.BufferRateLimited): A.gql({}, "query { x }")
        with patch.object(A.urllib.request, "urlopen") as op:
            with self.assertRaises(A.BufferRateLimited): A.gql({}, "query { x }")
            op.assert_not_called()  # persisted: a restart does not hammer Buffer again
        self.assertLessEqual(A.backoff_until() - A.time.time(), 31 * 86400 + 1)
        self.assertEqual(A.load_buf()["window"], "30d")
        with patch.object(A, "call") as call, patch.object(A, "buffer_key", return_value="k"):
            with self.assertRaises(A.BufferRateLimited): A.mirror_buffer({}, "t")
        self.assertTrue(call.call_args.args[1]["rows"][0]["data"]["retry_at"])
        st = {"done": {}}
        r = A.run_op({}, "t", {"id": "p", "op": "buffer.create_draft", "args": self.args}, st)
        self.assertEqual(r["status"], "failed"); self.assertIn("rejected", r["error"]); self.assertNotIn("p", A.load_state().get("submitting", {}))
    def test_backoff_without_headers_is_exponential(self):
        now = A.time.time()
        b1 = A.note_429({}, b""); b2 = A.note_429({}, b"")
        self.assertAlmostEqual(b1["backoff_until"] - now, A.BUFFER_BACKOFF_MIN_S, delta=5)
        self.assertAlmostEqual(b2["backoff_until"] - now, A.BUFFER_BACKOFF_MIN_S * 4, delta=5)
    def test_refresh_429_is_failure_not_fake_success(self):
        import urllib.error
        with patch.object(A, "gql", side_effect=urllib.error.HTTPError(A.BUFFER_URL, 429, "rate limit", {}, None)), patch.object(A, "call"), patch.object(A, "buffer_key", return_value="test"):
            with self.assertRaisesRegex(RuntimeError, "HTTP 429"): A.mirror_buffer({}, "test")
    def test_check_actual_status_is_read_only(self):
        with patch.object(A, "gql", return_value={"post": {"id": CHANNEL, "status": "error", "error": {"message": "disconnected"}}}) as gql:
            r = A.op_check_post({}, {"post_id": CHANNEL}, "test")
        self.assertTrue(gql.call_args.args[1].startswith("query Status"))
        self.assertEqual(r["status"], "error"); self.assertEqual(r["error"], "disconnected")

    def test_manual_refresh_spam_costs_one_request(self):
        calls = []
        def gql(c, q, v=None, timeout=30):
            calls.append(q)
            if q == A.Q_ORGS: return {"account": {"organizations": [{"id": "o1"}]}}
            if q == A.Q_CHANNEL_FIELDS: return {"__type": {"fields": []}}
            return {"channels": [], **{s: {"edges": []} for s in A.POST_STATUSES}}
        with patch.object(A, "gql", side_effect=gql), patch.object(A, "call"), patch.object(A, "buffer_key", return_value="k"):
            st = {"done": {}}
            for i in range(20): A.run_op({}, "t", {"id": f"r{i}", "op": "buffer.refresh", "args": {}}, st)
        self.assertEqual(len(calls), 3)
    def test_restart_does_not_force_refresh(self):
        b = A.load_buf(); b["last_refresh_at"] = A.time.time(); A.save_buf(b)
        self.assertGreater(A.refresh_due(), 0)
        self.assertGreater(A.load_buf()["last_refresh_at"] + A.BUFFER_REFRESH_S, A.time.time() + 3600)
    def test_new_key_clears_old_backoff(self):
        with patch.object(A, "buffer_key", return_value="old"): A.sync_key({})
        A.note_429({"RateLimit-Reset": "2099-01-01T00:00:00Z"}, b"")
        self.assertTrue(A.backoff_until())
        with patch.object(A, "buffer_key", return_value="old"): A.sync_key({})
        self.assertTrue(A.backoff_until())  # same key: backoff kept
        with patch.object(A, "buffer_key", return_value="new"): A.sync_key({})
        self.assertFalse(A.backoff_until())  # replaced key: fresh limits
    def test_status_checks_are_cached(self):
        with patch.object(A, "gql", return_value={"post": {"id": CHANNEL, "status": "sent"}}) as gql:
            A.op_check_post({}, {"post_id": CHANNEL}, "t"); r = A.op_check_post({}, {"post_id": CHANNEL}, "t")
        self.assertEqual(gql.call_count, 1); self.assertTrue(r["cached"])

if __name__ == "__main__": unittest.main()