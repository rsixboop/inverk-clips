"""Live segment clock: a timestamp discontinuity must not shift buffer wall times (fragments / "no media before")."""
import json, os, sys, tempfile, time, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "public", "recorder"))
import recorder as R


def session(rows, mtimes, src="mtime"):
    d = tempfile.mkdtemp()
    with open(os.path.join(d, "list.csv"), "w") as f:
        for name, a, b in rows: f.write(f"{name},{a},{b}\n")
    for (name, _a, _b), m in zip(rows, mtimes):
        p = os.path.join(d, name); open(p, "wb").write(b"x"); os.utime(p, (m, m))
    json.dump({"wall": mtimes[0] - (rows[0][2] - rows[0][1]), "pts": rows[0][1], **({"src": src} if src else {})}, open(os.path.join(d, "meta.json"), "w"))
    return d


class SegmentClock(unittest.TestCase):
    def test_contiguous_live_session_is_unchanged(self):
        t = time.time() - 100
        d = session([("s0.ts", 0, 10), ("s1.ts", 10, 20), ("s2.ts", 20, 30)], [t + 10, t + 20, t + 30])
        segs = R.read_index(d)
        self.assertAlmostEqual(segs[0][1], t, places=3); self.assertAlmostEqual(segs[2][2], t + 30, places=3)

    def test_pts_jump_uses_file_close_time(self):
        # Ad break: PTS jumps +60 s between s1 and s2 while real time advanced 10 s.
        t = time.time() - 100
        d = session([("s0.ts", 0, 10), ("s1.ts", 10, 20), ("s2.ts", 80, 90), ("s3.ts", 90, 100)], [t + 10, t + 20, t + 30, t + 40])
        segs = R.read_index(d)
        self.assertAlmostEqual(segs[2][2], t + 30, places=3); self.assertAlmostEqual(segs[2][1], t + 20, places=3)
        self.assertAlmostEqual(segs[3][2], t + 40, places=3)
        for a, b in zip(segs, segs[1:]): self.assertLess(abs(b[1] - a[2]), 0.5)

    def test_overlong_segment_is_clamped(self):
        t = time.time() - 100
        d = session([("s0.ts", 0, 10), ("s1.ts", 10, 60)], [t + 10, t + 20])  # PTS claims 50 s, real 10 s
        segs = R.read_index(d)
        self.assertLessEqual(segs[1][2] - segs[1][1], R.SEG * 1.5); self.assertAlmostEqual(segs[1][2], t + 20, places=3)

    def test_fixture_anchor_without_src_keeps_pts_clock(self):
        d = session([("s0.ts", 0, 10), ("s1.ts", 80, 90)], [time.time(), time.time()], src=None)
        segs = R.read_index(d)
        self.assertAlmostEqual(segs[1][1] - segs[0][1], 80, places=3)

    def test_twitch_ads_disabled(self):
        self.assertIn("--twitch-disable-ads", R.streamlink_cmd("https://www.twitch.tv/x"))
        self.assertNotIn("--twitch-disable-ads", R.streamlink_cmd("https://www.youtube.com/watch?v=x"))


if __name__ == "__main__":
    unittest.main()
