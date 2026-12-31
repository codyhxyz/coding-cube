# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "opencv-python-headless"]
# ///
"""Puts the cube into the GTA IV trailer. uv run gta.py still 520 577 ... | film"""
import json, sys, subprocess, glob, os
from multiprocessing import Pool
import cv2, numpy as np
cv2.setNumThreads(1)
HERE = os.path.dirname(os.path.abspath(__file__)); D = HERE + "/out/gta"
J = json.load(open(HERE + "/gta.json")); SHOTS = J["shots"]; FPS = J["fps"]
_cap = None
def read(i):
    global _cap
    if _cap is None: _cap = cv2.VideoCapture(D + "/intra.mp4")
    if int(_cap.get(cv2.CAP_PROP_POS_FRAMES)) != i: _cap.set(cv2.CAP_PROP_POS_FRAMES, i)
    ok, f = _cap.read()
    if not ok: raise RuntimeError(f"no trailer frame {i}")
    return f.astype(np.float32) / 255
def plate(s, f):
    p0, p1 = s["plate"]; u = (f - s["a"]) / (s["b"] - 1 - s["a"])
    if not s.get("logo"): return read(round(p0 + (p1 - p0) * u))
    p = p0 + (p1 - p0) * (1 - (1 - min(1, (f - s["a"]) / 170)) ** 2); i = int(p)  # slowed, so the IV never arrives
    return cv2.addWeighted(read(i), 1 - (p - i), read(min(p1, i + 1)), p - i, 0)
luma = lambda x: x @ np.array([.114, .587, .299], np.float32)
step = lambda x, a, b: (lambda t: t * t * (3 - 2 * t))(np.clip((x - a) / (b - a), 0, 1))
blur = lambda x, s: cv2.GaussianBlur(x, (0, 0), s)
def fat(x, s):  # a wide blur, done small
    h, w = x.shape[:2]; return cv2.resize(blur(cv2.resize(x, (w // 8, h // 8), interpolation=cv2.INTER_AREA), s / 8), (w, h))
def lens(x, r):
    """Out of focus the way a lens does it: a disc, in light rather than in pixels, so highlights bloom."""
    k = 2 * r + 1; y, z = np.ogrid[-r:r + 1, -r:r + 1]; disc = ((y * y + z * z) <= r * r + r * .5).astype(np.float32); s = cv2.resize(x, (960, 540), interpolation=cv2.INTER_AREA)
    return cv2.resize(np.sqrt(np.maximum(0, cv2.filter2D(s * s, -1, disc / disc.sum(), borderType=cv2.BORDER_REFLECT))), (1920, 1080), interpolation=cv2.INTER_CUBIC)

def sky(bg, s):
    """1 where the sky is. Brightness finds it; being joined to a big bright area at the top keeps lit windows out."""
    lo, hi = s["sky"]; L = luma(bg); soft = step(L, lo, hi)
    m = cv2.morphologyEx((L > (lo + hi) / 2).astype(np.uint8), cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
    k, lab, st, _ = cv2.connectedComponentsWithStats(m, connectivity=4)
    m = ((st[:, cv2.CC_STAT_TOP] < 12) & (st[:, cv2.CC_STAT_AREA] > 4000) & (np.arange(k) > 0)).astype(np.uint8)[lab]
    k, lab, st, _ = cv2.connectedComponentsWithStats(1 - m, connectivity=4)  # dark flecks of cloud are still sky
    m |= ((st[:, cv2.CC_STAT_AREA] < 1500) & (st[:, cv2.CC_STAT_TOP] > 0) & (np.arange(k) > 0)).astype(np.uint8)[lab]
    m = np.maximum(blur(cv2.erode(m, np.ones((5, 5), np.uint8)).astype(np.float32), 1.0), soft * cv2.dilate(m, np.ones((3, 3), np.uint8)))
    hold = np.ones_like(m)
    for p in s["solid"]: cv2.fillPoly(hold, [np.array(p, np.int32)], 0.0, cv2.LINE_AA)
    return m * hold

def cube(f):
    full = np.zeros((1080, 1920, 4), np.float32); exposures = glob.glob(f"{D}/cube/{f}_*.png")
    if not exposures: raise RuntimeError(f"frame {f}: no cube renders")
    for g in exposures:
        x0, y0 = map(int, os.path.basename(g)[:-4].split("_")[2:]); im = cv2.imread(g, cv2.IMREAD_UNCHANGED).astype(np.float32) / 255
        if im.shape[2] == 3: im = np.dstack([im, np.ones(im.shape[:2], np.float32)])
        im[..., :3] *= im[..., 3:]; im = cv2.resize(im, (im.shape[1] // 2, im.shape[0] // 2), interpolation=cv2.INTER_AREA); full[y0:y0 + im.shape[0], x0:x0 + im.shape[1]] += im / len(exposures)
    return full[..., :3], full[..., 3]

def frame(f):
    s = next((s for s in SHOTS if s["a"] <= f < s["b"]), None)
    if s is None: return np.zeros((1080, 1920, 3), np.uint8)
    t = (f - s["a"]) / FPS; bg = plate(s, f); c, a = cube(f)
    if s.get("logo"):
        # As the trailer does it: on the swell, 4 s in, the city goes dark everywhere but inside the mark.
        pts = cv2.findNonZero((a[:835] > .08).astype(np.uint8)); hull = np.zeros((1080, 1920), np.float32)
        if pts is not None: cv2.fillConvexPoly(hull, cv2.convexHull(pts), 1.0, cv2.LINE_AA)
        dark = 1 - step(t, 4.0, 4.7); show = step(t, 1.2, 2.6)
        bg = bg * (dark + (1 - dark) * hull)[..., None] * (1 - .55 * step(t, 2.4, 4.0) * hull)[..., None]
        return finish(bg * (1 - (a * show)[..., None]) + c * show, f, step(t, 11.0, 9.9))
    if s["a"] < 502: v = step(t, 0, .3) * (1 if s["id"] == "ferry" else step(t, (s["b"] - s["a"]) / FPS, (s["b"] - s["a"]) / FPS - .15)); a, c = a * v, c * v
    if s.get("blur"): bg = lens(bg, s["blur"])
    if "sky" not in s: bg = bg * .86
    c = c * (1 - s["haze"]) + fat(bg, 90) * a[..., None] * s["haze"]
    edge = np.clip(fat(1 - a, 9) * 1.6, 0, 1)[..., None] * a[..., None]; c = c + edge * fat(bg, 24) * (.30 if "sky" in s else .14)  # light wraps the edges
    if "sky" in s:
        m = sky(bg, s); near = blur(cv2.dilate(m, np.ones((9, 9), np.uint8)), 1.5) * a
        bg = bg * (1 - near[..., None]) + cv2.erode(bg, np.ones((7, 7), np.uint8)) * near[..., None]  # take the old sky off the buildings' edges
        c, a = c * m[..., None], a * m
    elif "shadow" in s: x, y, w, h, o = s["shadow"]; sh = np.zeros((1080, 1920), np.float32); cv2.ellipse(sh, (x, y), (w // 2, h // 2), 0, 0, 360, 1.0, -1); bg = bg * (1 - o * fat(sh, 34))[..., None]
    out = np.clip(bg * (1 - a[..., None]) + c, 0, 1); return finish(1 - (1 - out) * (1 - np.clip(fat(np.maximum(0, c - .45), 9) * .5, 0, 1)), f)
def finish(x, f, fade=1.0):
    n = cv2.resize(np.random.default_rng(f).standard_normal((540, 960), np.float32), (1920, 1080)) * .007
    x = np.clip(x, 0, 1); return (np.clip((x + n[..., None] * (x > .004)) * fade, 0, 1) * 255 + .5).astype(np.uint8)
def raw(f): return frame(f).tobytes()

# The music plays straight to the last string, then joins Niko's last line, then the last swell.
MIX = ("[1:a]asplit=3[p][q][r];[p]atrim=0:31.05,afade=t=out:st=30.55:d=0.5[a];[q]atrim=40.40:44.10,asetpts=PTS-STARTPTS,afade=t=in:d=0.3,afade=t=out:st=3.45:d=0.25,adelay=30520:all=1[b];"
       "[r]atrim=46.30:55.60,asetpts=PTS-STARTPTS,afade=t=in:d=0.25,afade=t=out:st=6.2:d=1.3,adelay=33970:all=1[c];[a][b][c]amix=inputs=3:normalize=0:duration=longest[m]")
if __name__ == "__main__":
    cmd, args = sys.argv[1], sys.argv[2:]
    with Pool(6) as pool:
        if cmd == "still":
            for f, im in zip(args, pool.map(frame, map(int, args), 1)): cv2.imwrite(f"{D}/still-{int(f):04d}.png", im)
        if cmd == "film":
            ff = subprocess.Popen(["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", "1920x1080", "-r", "30000/1001", "-i", "-", "-i", D + "/trailer.mp4", "-filter_complex", "[0:v]scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[v];" + MIX, "-map", "[v]", "-map", "[m]",
                "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-c:a", "aac", "-b:a", "256k", "-t", str(J["frames"] / FPS), "-movflags", "+faststart", HERE + "/out/things-will-be-different.mp4"], stdin=subprocess.PIPE)
            for b in pool.imap(raw, range(J["frames"]), 4): ff.stdin.write(b)
            ff.stdin.close(); sys.exit(ff.wait())
