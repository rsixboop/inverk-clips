"""Offline YouTube contract tests: never contacts Google."""
import importlib.util, io, json, os, tempfile, unittest, urllib.error
from unittest.mock import patch
spec = importlib.util.spec_from_file_location("agent", os.path.join(os.path.dirname(__file__), "../../public/vps/inverk_agent.py"))
A = importlib.util.module_from_spec(spec); spec.loader.exec_module(A)
CID = "UC" + "a" * 22

class Resp(io.BytesIO):
    def __init__(self, body=b"", headers=None): super().__init__(body); self.headers = headers or {}
    def __enter__(self): return self
    def __exit__(self, *a): return False

class YouTube(unittest.TestCase):
    def setUp(self):
        self.t = tempfile.TemporaryDirectory(); self.saved = (A.STATE_DIR, A.CONF_DIR); A.STATE_DIR = A.CONF_DIR = self.t.name
        with open(os.path.join(self.t.name, "youtube_client.json"), "w") as f: json.dump({"installed": {"client_id": "id", "client_secret": "sec"}}, f)
        A.save_yt({"channels": {CID: {"title": "GTA", "refresh_token": "rt"}}, "videos": {}}); A._yt_tokens[CID] = ("at", 9e12)
        self.args = {"job_id": "22222222-2222-4222-8222-222222222222", "channel_id": CID, "video_url": "https://x.example/clip.mp4", "title": "Хук", "description": "d #Shorts", "tags": ["gta6"], "privacy": "private"}
    def tearDown(self): A.STATE_DIR, A.CONF_DIR = self.saved; A._yt_tokens.clear(); self.t.cleanup()

    def fake(self, put=None, start=None):
        calls = []
        def urlopen(req, timeout=None):
            url = req if isinstance(req, str) else req.full_url; m = getattr(req, "method", "GET"); calls.append((m, url))
            if url.startswith("https://x.example/"): return Resp(b"\0" * 1000)
            if "uploadType=resumable" in url:
                if start: raise start
                self.meta = json.loads(req.data); return Resp(b"", {"location": "https://upload.example/s1"})
            if url == "https://upload.example/s1":
                if put: raise put
                return Resp(json.dumps({"id": "vid123", "status": {"privacyStatus": "private"}}).encode())
            raise AssertionError(url)
        return urlopen, calls

    def test_client_file_and_upload(self):
        self.assertEqual(A.yt_client({}), {"client_id": "id", "client_secret": "sec"})
        u, calls = self.fake(); st = {"done": {}}
        with patch.object(A.urllib.request, "urlopen", u): r = A.op_yt_upload({}, self.args, "c1", st)
        self.assertEqual(r["video_id"], "vid123"); self.assertEqual(r["url"], "https://youtube.com/shorts/vid123")
        self.assertEqual(self.meta["status"], {"privacyStatus": "private", "selfDeclaredMadeForKids": False}); self.assertEqual(self.meta["snippet"]["categoryId"], "20")
        self.assertIn("vid123", A.load_yt()["videos"])
    def test_rejected_start_is_definite(self):
        err = urllib.error.HTTPError("u", 403, "x", {}, io.BytesIO(b'{"error":{"errors":[{"reason":"quotaExceeded"}]}}'))
        u, _ = self.fake(start=err); st = {"done": {}}
        with patch.object(A.urllib.request, "urlopen", u):
            with self.assertRaisesRegex(RuntimeError, "rejected: HTTP 403 quota"): A.op_yt_upload({}, self.args, "c2", st)
        self.assertNotIn("c2", st.get("submitting", {}))
    def test_interrupted_upload_is_ambiguous_and_never_retried(self):
        u, _ = self.fake(put=TimeoutError()); st = {"done": {}}
        with patch.object(A.urllib.request, "urlopen", u):
            with self.assertRaisesRegex(RuntimeError, "ambiguous"): A.op_yt_upload({}, self.args, "c3", st)
            with self.assertRaisesRegex(RuntimeError, "ambiguous: earlier upload"): A.op_yt_upload({}, self.args, "c3", st)
    def test_bad_args(self):
        with self.assertRaises(RuntimeError): A.op_yt_upload({}, {**self.args, "channel_id": "nope"}, "c4", {"done": {}})
        with self.assertRaises(RuntimeError): A.op_yt_upload({}, {**self.args, "privacy": "secret"}, "c5", {"done": {}})

if __name__ == "__main__": unittest.main()
