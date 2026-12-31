# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "opencv-python-headless"]
# ///
"""Puts the cube into the GTA IV trailer. uv run gta.py track [shot ...] | still 520 577 ... | film"""
import json, sys, subprocess, glob, os
from multiprocessing import Pool
import cv2, numpy as np
cv2.setNumThreads(1)
HERE = os.path.dirname(os.path.abspath(__file__)); D = HERE + "/out/gta"
J = json.load(open(HERE + "/gta.json")); SHOTS = J["shots"]; BY = {s["id"]: s for s in SHOTS}
CUTS = [s["a"] for s in SHOTS if 502 <= s["a"] <= 914]
BEATS = [a + (b - a) * k / 4 for a, b in zip(CUTS, CUTS[1:]) for k in range(4)]
_cap = None
def read(i):
    global _cap
    if _cap is None: _cap = cv2.VideoCapture(D + "/intra.mp4")
    if int(_cap.get(cv2.CAP_PROP_POS_FRAMES)) != i: _cap.set(cv2.CAP_PROP_POS_FRAMES, i)
    ok, f = _cap.read()
    if not ok: raise RuntimeError(f"no trailer frame {i}")
    return f
def plate(f):
    """The trailer behind frame f: blended cut frames swapped for clean ones, and the skyline slowed so the IV never arrives."""
    if f >= 1350:
        p = 1350 + 54 * (1 - (1 - min(1, (f - 1350) / 150)) ** 2.78); i = int(p); w = p - i
        return cv2.addWeighted(read(i), 1 - w, read(min(1404, i + 1)), w, 0).astype(np.float32) / 255
    for s in SHOTS:
        if s["a"] <= f < s.get("in", 0): f = s["in"]
    return read(f).astype(np.float32) / 255
luma = lambda x: x @ np.array([.114, .587, .299], np.float32)
step = lambda x, a, b: (lambda t: t * t * (3 - 2 * t))(np.clip((x - a) / (b - a), 0, 1))
blur = lambda x, s: cv2.GaussianBlur(x, (0, 0), s)
def fat(x, s):  # a wide blur, done small
    h, w = x.shape[:2]; return cv2.resize(blur(cv2.resize(x, (w // 8, h // 8), interpolation=cv2.INTER_AREA), s / 8), (w, h))

def track(s):
    """Follow the trailer's camera, so the cube stays put in the city. Also how far each frame is faded to black."""
    n = range(s["a"], s["b"]); mid = (s["a"] + s["b"]) // 2; cx, cy = s["c"]
    small = [cv2.resize(plate(f), (960, 540), interpolation=cv2.INTER_AREA) for f in n]
    p95 = np.array([np.percentile(luma(x), 97) for x in small]); gain = np.minimum(1, p95 / np.percentile(p95, 80))
    slow = s["a"] < 502 or s["a"] >= 914
    gain = np.where(gain > .93, 1, gain) if slow else np.ones(len(n))
    g8 = [np.clip(luma(x) / max(g, .05) * 255, 0, 255).astype(np.uint8) for x, g in zip(small, gain)]
    M = {mid: np.eye(3)}
    def hop(i, j):
        if min(gain[i - s["a"]], gain[j - s["a"]]) < .15: return np.eye(3)
        A, B = g8[i - s["a"]], g8[j - s["a"]]; p = cv2.goodFeaturesToTrack(A, 500, .01, 8)
        if p is None: return np.eye(3)
        q, ok, _ = cv2.calcOpticalFlowPyrLK(A, B, p, None, winSize=(25, 25), maxLevel=4); ok = ok.ravel() == 1
        if ok.sum() < 12: return np.eye(3)
        m, _ = cv2.estimateAffinePartial2D(p[ok] * 2, q[ok] * 2, ransacReprojThreshold=1.5)
        return np.eye(3) if m is None else np.vstack([m, [0, 0, 1]])
    for i in range(mid, s["b"] - 1): M[i + 1] = hop(i, i + 1) @ M[i]
    for i in range(mid, s["a"], -1): M[i - 1] = hop(i, i - 1) @ M[i]
    k = s.get("follow", 1); pos = np.array([(M[f] @ [cx, cy, 1])[:2] - [cx, cy] for f in n]) * k; sc = 1 + (np.array([np.hypot(*M[f][:2, 0]) for f in n]) - 1) * k
    w = np.hanning(9)[1:-1]; w /= w.sum(); sm = lambda v: np.convolve(np.pad(v, 3, mode="edge"), w, "valid")
    return s["id"], [[round(float(v), 4) for v in r] for r in zip(cx + sm(pos[:, 0]), cy + sm(pos[:, 1]), sm(sc), gain)]

def sky(bg, s, g):
    """1 where the sky is. Brightness finds it; being joined to the biggest bright area at the top keeps lit windows out."""
    lo, hi = s["sky"]; L = luma(bg) / max(g, .05); soft = step(L, lo, hi)
    if "loose" in s:  # lattice and cables: sky shows through in hundreds of pieces
        return soft * step(np.arange(1080, dtype=np.float32)[:, None], s["loose"], s["loose"] - 40)
    m = cv2.morphologyEx((L > (lo + hi) / 2).astype(np.uint8), cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
    if "open" in s: m = cv2.morphologyEx(m, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (s["open"],) * 2))  # a lit window on the edge of a tower is not sky
    k, lab, st, _ = cv2.connectedComponentsWithStats(m, connectivity=4)
    keep = [i for i in range(1, k) if st[i, cv2.CC_STAT_TOP] < 12 and st[i, cv2.CC_STAT_AREA] > 4000]
    pick = np.zeros(k, np.uint8); pick[keep] = 1; m = pick[lab]
    inv, lab, st, _ = cv2.connectedComponentsWithStats(1 - m, connectivity=4)  # dark flecks of cloud are still sky
    m |= ((st[:, cv2.CC_STAT_AREA] < 1500) & (st[:, cv2.CC_STAT_TOP] > 0) & (np.arange(inv) > 0)).astype(np.uint8)[lab]
    core = blur(cv2.erode(m, np.ones((5, 5), np.uint8)).astype(np.float32), 1.0)
    m = np.maximum(core, soft * cv2.dilate(m, np.ones((3, 3), np.uint8)))
    if "solid" in s: hold = np.ones_like(m); [cv2.fillPoly(hold, [np.array(p, np.int32)], 0.0, cv2.LINE_AA) for p in s["solid"]]; m = m * hold
    return m

def cube(f):
    g = glob.glob(f"{D}/cube/{f}_*.png")
    if len(g) != 1: raise RuntimeError(f"frame {f}: {len(g)} cube renders")
    x0, y0 = map(int, os.path.basename(g[0])[:-4].split("_")[1:]); im = cv2.imread(g[0], cv2.IMREAD_UNCHANGED).astype(np.float32) / 255
    im[..., :3] *= im[..., 3:]; im = cv2.resize(im, (im.shape[1] // 2, im.shape[0] // 2), interpolation=cv2.INTER_AREA)
    full = np.zeros((1080, 1920, 4), np.float32); full[y0:y0 + im.shape[0], x0:x0 + im.shape[1]] = im
    return full[..., :3], full[..., 3]

TR = None
def frame(f):
    global TR
    if TR is None: TR = json.load(open(D + "/track.json"))
    bg = plate(f) if f < 1560 else np.zeros((1080, 1920, 3), np.float32)
    s = next((s for s in SHOTS if s["a"] <= f < s["b"]), None)
    if s is None: return finish(bg, f)
    x, y, k, g = TR[s["id"]][f - s["a"]]; c, a = cube(f)
    if s.get("logo"):
        # As the trailer does it: the city goes dark everywhere but inside the mark.
        pts = cv2.findNonZero((a[:835] > .08).astype(np.uint8)); hull = np.zeros((1080, 1920), np.float32)
        if pts is not None: cv2.fillConvexPoly(hull, cv2.convexHull(pts), 1.0, cv2.LINE_AA)
        dark = 1 - step(f, 1428, 1458); show = step(f, 1402, 1424)
        bg = bg * (dark + (1 - dark) * hull)[..., None] * (1 - .5 * step(f, 1412, 1445) * hull)[..., None]
        out = bg * (1 - (a * show)[..., None]) + c * show; return finish(out, f, step(f, 1662, 1630))
    if "out" in s: a, c = (v * (1 - step(f, s["out"], s["out"] + 26)) for v in (a, c))
    bright = 1 + max((.45 if b in CUTS else .2) * np.exp(-(f - b) / 3) for b in BEATS + [-99] if b <= f)  # the text flares on the beat
    c = c * bright * g; near = fat(bg, 90); air = near * a[..., None]
    c = c * (1 - s["haze"]) + air * s["haze"] * 1.0
    edge = np.clip(fat(1 - a, 9) * 1.6, 0, 1)[..., None] * a[..., None]; c = c + edge * fat(bg, 24) * (.30 if "sky" in s else .16)   # light wraps the edges
    if "sky" in s: 
        m = sky(bg, s, g); near_edge = blur(cv2.dilate(m, np.ones((9, 9), np.uint8)), 1.5) * a
        bg = bg * (1 - near_edge[..., None]) + cv2.erode(bg, np.ones((7, 7), np.uint8)) * near_edge[..., None]  # take the old sky off the buildings' edges
        c, a = c * m[..., None], a * m
    if "shadow" in s:
        sx, sy, w, h, o = s["shadow"]; sh = np.zeros((1080, 1920), np.float32); dx, dy = x - s["c"][0], y - s["c"][1]
        cv2.ellipse(sh, (int(sx + dx), int(sy + dy)), (int(w * k / 2), int(h * k / 2)), 0, 0, 360, 1.0, -1); bg = bg * (1 - o * fat(sh, 34))[..., None]
    out = bg * (1 - a[..., None]) + c
    glow = fat(np.maximum(0, c - .45), 7); return finish(1 - (1 - np.clip(out, 0, 1)) * (1 - np.clip(glow * .5, 0, 1)), f)
def finish(x, f, fade=1.0):
    n = np.random.default_rng(f).standard_normal((540, 960), np.float32); n = cv2.resize(n, (1920, 1080)) * .007
    x = np.clip(x, 0, 1); return (np.clip((x + n[..., None] * (x > .004)) * fade, 0, 1) * 255 + .5).astype(np.uint8)
def raw(f): return frame(f).tobytes()

if __name__ == "__main__":
    cmd, args = sys.argv[1], sys.argv[2:]
    with Pool(6) as pool:
        if cmd == "track":  # all shots, or only the ones named
            old = json.load(open(D + "/track.json")) if args else {}
            json.dump(old | dict(pool.map(track, [BY[a] for a in args] or SHOTS, 1)), open(D + "/track.json", "w"))
        if cmd == "still":
            for f, im in zip(args, pool.map(frame, map(int, args), 1)): cv2.imwrite(f"{D}/still-{int(f):04d}.png", im)
        if cmd == "film":
            ff = subprocess.Popen(["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", "1920x1080", "-r", "30000/1001", "-i", "-", "-i", D + "/trailer.mp4", "-map", "0:v", "-map", "1:a",
                "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-c:v", "libx264", "-preset", "medium", "-crf", "20",
                "-c:a", "aac", "-b:a", "256k", "-shortest", "-movflags", "+faststart", HERE + "/out/things-will-be-different.mp4"], stdin=subprocess.PIPE)
            for b in pool.imap(raw, range(J["frames"]), 4): ff.stdin.write(b)
            ff.stdin.close(); sys.exit(ff.wait())
