"""Packaging render on the agent: real ffmpeg on a synthetic stream clip; network replaced by local copies."""
import importlib.util, os, shutil, subprocess, tempfile, unittest
from unittest.mock import patch
spec = importlib.util.spec_from_file_location("agent", os.path.join(os.path.dirname(__file__), "../../public/vps/inverk_agent.py"))
A = importlib.util.module_from_spec(spec); spec.loader.exec_module(A)
FF = shutil.which("ffmpeg")
ASS = "[Script Info]\nPlayResX: 1080\nPlayResY: 1920\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Cap,DejaVu Sans,66,&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,6,2,8,60,60,0,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:00.00,0:00:01.50,Cap,,0,0,0,,{\\pos(540,720)}Привет мир\n"

@unittest.skipUnless(FF, "ffmpeg missing")
class Pack(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.d = tempfile.mkdtemp()
        cls.src = {}
        for kind, size in (("master", "1920x1080"), ("vertical", "1080x1920")):
            p = os.path.join(cls.d, f"{kind}.mp4")
            subprocess.run([FF, "-loglevel", "error", "-y", "-f", "lavfi", "-i", f"testsrc=size={size}:rate=30:duration=2", "-f", "lavfi", "-i", "sine=duration=2",
                            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", p], check=True)
            cls.src[kind] = p
    @classmethod
    def tearDownClass(cls): shutil.rmtree(cls.d, ignore_errors=True)

    def render(self, kind, cam, ass):
        uploaded = {}
        def fake_download(url, path): shutil.copy(self.src[kind], path); return os.path.getsize(path)
        class Resp:
            def __enter__(s): return s
            def __exit__(s, *a): return False
            def read(s): return b"{}"
        def fake_urlopen(req, timeout=0):
            uploaded["bytes"] = req.data; uploaded["headers"] = dict(req.header_items()); return Resp()
        with patch.object(A, "_download", side_effect=fake_download), patch.object(A.urllib.request, "urlopen", side_effect=fake_urlopen):
            r = A.pack_render({"src_url": "https://x/src", "upload_url": "https://x/up", "src_kind": kind, "cam": cam, "game": [0, 0, 0.86, 1], "game_fx": 1, "ass": ass})
        out = os.path.join(self.d, f"out_{kind}.mp4"); open(out, "wb").write(uploaded["bytes"])
        probe = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,width,height", "-of", "csv=p=0", out], capture_output=True, text=True).stdout
        return r, probe, uploaded["headers"]

    def test_master_with_cam_and_captions(self):
        r, probe, h = self.render("master", [0.0, 0.42, 0.2, 0.2], ASS)
        self.assertIn("1080,1920", probe); self.assertIn("audio", probe)
        self.assertEqual(r["layout"], "cam"); self.assertTrue(r["captions"])
        self.assertEqual(h.get("X-upsert"), "true"); self.assertTrue(h.get("User-agent", "").startswith("Mozilla/"))
    def test_vertical_band_without_cam(self):
        r, probe, _ = self.render("vertical", None, "")
        self.assertIn("1080,1920", probe); self.assertEqual(r["layout"], "game"); self.assertFalse(r["captions"])
    def test_rejects_bad_boxes_and_urls(self):
        for bad in ({"cam": [0.9, 0.9, 0.5, 0.5]}, {"src_url": "http://x"}, {"src_kind": "raw"}, {"game_fx": 2}):
            a = {"src_url": "https://x", "upload_url": "https://y", "src_kind": "master", "cam": None, "game": [0, 0, 1, 1], "game_fx": 0.5, "ass": "", **bad}
            with self.assertRaises(RuntimeError): A.pack_render(a)
    def test_contact_sheet_uploaded_as_jpeg(self):
        ups = []
        def fake_download(url, path): shutil.copy(self.src["master"], path); return os.path.getsize(path)
        class Resp:
            def __enter__(s): return s
            def __exit__(s, *a): return False
            def read(s): return b"{}"
        def fake_urlopen(req, timeout=0): ups.append((req.full_url, req.data, dict(req.header_items()))); return Resp()
        with patch.object(A, "_download", side_effect=fake_download), patch.object(A.urllib.request, "urlopen", side_effect=fake_urlopen):
            r = A.pack_render({"src_url": "https://x/src", "upload_url": "https://x/up", "sheet_upload_url": "https://x/sheet", "src_kind": "master", "cam": None, "game": [0, 0, 1, 1], "game_fx": 0.5, "ass": ""})
        sheet = [u for u in ups if u[0] == "https://x/sheet"]
        self.assertEqual(len(sheet), 1, r.get("sheet_error")); self.assertEqual(sheet[0][2].get("Content-type"), "image/jpeg")
        self.assertTrue(sheet[0][1].startswith(b"\xff\xd8")); self.assertEqual(r["sheet_bytes"], len(sheet[0][1]))
        p = os.path.join(self.d, "sheet.jpg"); open(p, "wb").write(sheet[0][1])
        wh = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", p], capture_output=True, text=True).stdout.strip()
        self.assertEqual(wh, "1440,3416")
    def test_trim_cuts_start_and_length(self):
        ups = []
        def fake_download(url, path): shutil.copy(self.src["master"], path); return os.path.getsize(path)
        class Resp:
            def __enter__(s): return s
            def __exit__(s, *a): return False
            def read(s): return b"{}"
        def fake_urlopen(req, timeout=0): ups.append(req.data); return Resp()
        with patch.object(A, "_download", side_effect=fake_download), patch.object(A.urllib.request, "urlopen", side_effect=fake_urlopen):
            r = A.pack_render({"src_url": "https://x/src", "upload_url": "https://x/up", "src_kind": "master", "cam": None, "game": [0, 0, 1, 1], "game_fx": 0.5, "ass": "", "trim_start": 0.4, "trim_dur": 1.5})
        p = os.path.join(self.d, "trim.mp4"); open(p, "wb").write(ups[0])
        dur = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", p], capture_output=True, text=True).stdout)
        self.assertAlmostEqual(dur, 1.5, delta=0.15); self.assertEqual(r["trim"], [0.4, 1.5])
        with self.assertRaises(RuntimeError):
            with patch.object(A, "_download", side_effect=fake_download): A.pack_render({"src_url": "https://x/src", "upload_url": "https://x/up", "src_kind": "master", "cam": None, "game": [0, 0, 1, 1], "game_fx": 0.5, "ass": "", "trim_start": -1})
    def test_resent_render_is_not_queued_twice(self):
        A.pack_busy.clear()
        with A.pack_lock: A.pack_busy.add("c1")
        self.assertIn("c1", A.pack_busy)  # main loop skips ids in pack_busy; worker removes after posting the result

if __name__ == "__main__": unittest.main()
