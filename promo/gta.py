# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "opencv-python-headless"]
# ///
"""Puts the cube into the GTA IV trailer. uv run gta.py track [shot ...] | behind frame ... | still looks|glass frame ... | film looks|glass
There are two cuts of one film: in one the cube changes what it is made of, in the other it is glass all through."""
import json, sys, subprocess, glob, os
from multiprocessing import Pool
import cv2, numpy as np
cv2.setNumThreads(1)
HERE = os.path.dirname(os.path.abspath(__file__)); D = HERE + "/out/gta"
J = json.load(open(HERE + "/gta.json")); SHOTS = J["shots"]; BY = {s["id"]: s for s in SHOTS}; FPS = J["fps"]
CUTS = [s["at"][0] for s in SHOTS if s["at"][0] >= 502]
BEATS = [a + (b - a) * k / 4 for a, b in zip(CUTS, CUTS[1:]) for k in range(4)]
_cap = None
def read(i):
    global _cap
    if _cap is None: _cap = cv2.VideoCapture(D + "/intra.mp4")
    if int(_cap.get(cv2.CAP_PROP_POS_FRAMES)) != i: _cap.set(cv2.CAP_PROP_POS_FRAMES, i)
    ok, f = _cap.read()
    if not ok: raise RuntimeError(f"no trailer frame {i}")
    return f
def plate(s, u):
    """The trailer behind a shot, u of the way through it. The skyline is slowed so the IV never arrives."""
    p = s["a"] + (s["b"] - 1 - s["a"]) * (1 - (1 - min(1, u * 2)) ** 2 if s.get("logo") else u); i = int(p) if s.get("logo") else round(p); w = max(0, p - i) if s.get("logo") else 0
    x = read(i).astype(np.float32) / 255; return x if w == 0 else x * (1 - w) + read(i + 1).astype(np.float32) / 255 * w
luma = lambda x: x @ np.array([.114, .587, .299], np.float32)
step = lambda x, a, b: (lambda t: t * t * (3 - 2 * t))(np.clip((x - a) / (b - a), 0, 1))
blur = lambda x, s: cv2.GaussianBlur(x, (0, 0), s)
def fat(x, s):  # a wide blur, done small
    h, w = x.shape[:2]; return cv2.resize(blur(cv2.resize(x, (w // 8, h // 8), interpolation=cv2.INTER_AREA), s / 8), (w, h))

def lens(x, r):
    """Out of focus the way a lens does it: a disc, in light rather than in pixels."""
    y, z = np.ogrid[-r:r + 1, -r:r + 1]; disc = (y * y + z * z <= r * r + r * .5).astype(np.float32); s = cv2.resize(x, (960, 540), interpolation=cv2.INTER_AREA)
    return cv2.resize(np.sqrt(np.maximum(0, cv2.filter2D(s * s, -1, disc / disc.sum(), borderType=cv2.BORDER_REFLECT))), (1920, 1080), interpolation=cv2.INTER_CUBIC)

def track(s):
    """Follow the trailer's camera, so the cube stays put in the city. Also how far each frame is faded to black."""
    n = range(s["a"], s["b"]); mid = (s["a"] + s["b"]) // 2; cx, cy = s["c"]
    small = [cv2.resize(read(f).astype(np.float32) / 255, (960, 540), interpolation=cv2.INTER_AREA) for f in n]
    p95 = np.array([np.percentile(luma(x), 97) for x in small]); gain = np.minimum(1, p95 / np.percentile(p95, 80))
    slow = s["at"][0] < 502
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

PAPER = np.float32([0xe0, 0xdc, 0xcf]) / 255
def cube(f, look):
    full = np.zeros((1080, 1920, 4), np.float32); exposures = glob.glob(f"{D}/cube/{look}/{f}_*.png")
    if not exposures: raise RuntimeError(f"frame {f}: no cube renders in {look}")
    for g in exposures:
        x0, y0 = map(int, os.path.basename(g)[:-4].split("_")[2:]); im = cv2.imread(g, cv2.IMREAD_UNCHANGED).astype(np.float32) / 255
        if im.shape[2] == 3: im = np.dstack([im, np.ones(im.shape[:2], np.float32)])
        if look == "hairline": a = np.clip((1 - (im[..., :3] / PAPER).min(2)) * 1.12 - .01, 0, 1)[..., None]; im = np.dstack([np.clip(im[..., :3] - PAPER * (1 - a), 0, 1) * (a > 0), a])  # lift the ink off the paper
        else: im[..., :3] *= im[..., 3:]
        k = 3 if im.shape[1] == 5760 else 2; im = cv2.resize(im, (im.shape[1] // k, im.shape[0] // k), interpolation=cv2.INTER_AREA); full[y0:y0 + im.shape[0], x0:x0 + im.shape[1]] += im / len(exposures)
    return full[..., :3], full[..., 3]

def fill(x, keep):
    """Holes take the colour of what is around them."""
    steps = [(x * keep[..., None], keep)]
    while min(steps[-1][1].shape) > 4: c, w = steps[-1]; n = (max(1, c.shape[1] // 2), max(1, c.shape[0] // 2)); steps.append((cv2.resize(c, n, interpolation=cv2.INTER_AREA), cv2.resize(w, n, interpolation=cv2.INTER_AREA)))
    c, w = steps[-1]; out = c / np.maximum(w, 1e-4)[..., None]
    for c, w in reversed(steps[:-1]): out = c + cv2.resize(out, (c.shape[1], c.shape[0]), interpolation=cv2.INTER_CUBIC) * (1 - w[..., None])
    return out
def street(s, f, bg):
    """The city behind someone using it: out of focus, and turning with the hand."""
    f0 = s["at"][0]; bg = lens(bg, s["blur"]) * .8; P = np.array(TURN[s["id"]]); d = (P - (P.max(0) + P.min(0)) / 2) * np.minimum(1.25, np.array([62, 120]) / np.maximum(1, np.ptp(P, 0) / 2)); d[:, 0] *= -1
    if s["id"] == "coaster": d *= 0
    (dy, dx), v = d[f - f0], np.abs(d[f - f0] - d[max(0, f - f0 - 1)]) * .5; bg = cv2.warpAffine(bg, np.float32([[1.14, 0, dx - 134.4], [0, 1.14, dy - 75.6]]), (1920, 1080)); return cv2.blur(bg, (int(v[1]) + 1, int(v[0]) + 1))
def load():
    global TR, TURN
    if TR is None: TR = json.load(open(D + "/track.json")); TURN = json.load(open(D + "/turn.json"))
def behind(f):
    """What the cube stands in front of, for glass to look through. A tower in front of the cube is not behind it."""
    load(); s = next(s for s in SHOTS if s["at"][0] <= f < s["at"][1]); bg = plate(s, (f - s["at"][0]) / (s["at"][1] - 1 - s["at"][0]))
    if "c" not in s: bg = street(s, f, bg)
    elif "sky" in s: bg = fill(bg, 1 - cv2.dilate((sky(bg, s, 1) < .5).astype(np.uint8), np.ones((25, 25), np.uint8)).astype(np.float32))
    cv2.imwrite(f"{D}/behind/{f}.jpg", np.clip(bg * 255 + .5, 0, 255).astype(np.uint8), [cv2.IMWRITE_JPEG_QUALITY, 95])

def mips(path):
    x = cv2.imread(path).astype(np.float32) / 255; x *= 1 - .55 * np.clip((x[..., 1:2] - np.maximum(x[..., :1], x[..., 2:])) * 4, 0, 1); x = np.clip(x * 1.5 + .035, 0, 1)  # added lines are a wall of green from a distance
    return [cv2.copyMakeBorder(cv2.resize(x, (n, n), interpolation=cv2.INTER_AREA) * g, 1, 1, 1, 1, cv2.BORDER_CONSTANT) for n, g in ((384, 1), (160, 1.25), (64, 1.9), (24, 2.6))]
def hang(img, tex, quad, alpha=1.0, gain=1.0, add=False):
    """Put a terminal on a wall: four corners, clockwise from top left."""
    q = np.asarray(quad, np.float32); x0, y0 = np.floor(q.min(0) - 2).astype(int); x1, y1 = np.ceil(q.max(0) + 2).astype(int); x0, y0 = max(x0, 0), max(y0, 0); x1, y1 = min(x1, 1920), min(y1, 1080)
    if x1 - x0 < 2 or y1 - y0 < 2 or alpha <= 0: return
    size = np.linalg.norm(q[1] - q[0]) + np.linalg.norm(q[3] - q[0]); t = next((m for m in reversed(tex) if (m.shape[0] - 2) * 2 >= size), tex[0]); n = t.shape[0]
    M = cv2.getPerspectiveTransform(np.float32([[.5, .5], [n - 1.5, .5], [n - 1.5, n - 1.5], [.5, n - 1.5]]), q - np.float32([x0, y0]))
    a = np.zeros((n, n), np.float32); a[1:-1, 1:-1] = alpha; a = cv2.warpPerspective(a, M, (x1 - x0, y1 - y0), flags=cv2.INTER_LINEAR)[..., None]; c = cv2.warpPerspective(t, M, (x1 - x0, y1 - y0), flags=cv2.INTER_LINEAR)
    if add: img[y0:y1, x0:x1] += np.dstack([c * alpha * gain, a])  # one exposure of several, on a layer of its own
    else: img[y0:y1, x0:x1] = img[y0:y1, x0:x1] * (1 - a) + c * alpha * gain
def walls(id):
    """Every window in a shot, as four corners, in a fixed shuffled order."""
    out = []
    for *q, nx, ny in WALLS[id]:
        q = np.float32(q).reshape(4, 2); M = cv2.getPerspectiveTransform(np.float32([[0, 0], [nx, 0], [nx, ny], [0, ny]]), q); g = .07 if nx * ny > 1 else 0
        out += [cv2.perspectiveTransform(np.float32([[[i + g, j + g], [i + 1 - g, j + g], [i + 1 - g, j + 1 - g], [i + g, j + 1 - g]]]), M)[0] for j in range(ny) for i in range(nx)]
    return [out[i] for i in np.random.default_rng(len(out)).permutation(len(out))]
WALLS = json.load(open(HERE + "/gta-windows.json")); PULSE = .2491
def windows(img, s, f, t, pos, to, size):
    """The city's windows are terminals. In the first shot they come on; after that they leave for the cube, on the pulse. Returns how many are still up, 0 to 1."""
    global TEX
    if TEX is None: names = sorted({os.path.basename(p)[:-6] for p in glob.glob(D + "/windows/*.png")}); TEX = [[mips(f"{D}/windows/{n}_{k}.png") for k in range(4)] for n in names]
    all = walls(s["id"]); n = len(all); x, y, k = pos; c = np.float32(s["c"]); left = 0; sky = None
    for i, q in enumerate(all):
        r = np.random.default_rng(i * 7 + n); jit = r.random(3); tex = TEX[r.integers(len(TEX))][(f // 5 + i) % 4]; q = (q - c) * k + np.float32([x, y])
        if s.get("empty"):
            on = .45 + 3.0 * (i / n) ** .5; age = t - on
            if age < 0: continue
            pop = 1 - np.exp(-age / .05); mid = q.mean(0); hang(img, tex, mid + (q - mid) * (.7 + .3 * pop), min(1, pop * 1.3), 1 + 1.6 * np.exp(-age / .12)); continue
        if s.get("logo"): go, dur = 1.1 + 3.1 * (i / n) ** .7, .95
        else: go, dur = PULSE * (i * 4 // n) + jit[0] * .1 - (.25 if s["id"] in ("statue", "dome") else 0), .5
        stay = not s.get("logo") and s["id"] not in ("statue", "dome") and i % 3 == 0
        if t < go or stay: hang(img, tex, q); left += 1; continue
        if t - go > dur + .02: continue
        fly = np.zeros((1080, 1920, 4), np.float32) if sky is None else sky; sky = fly
        for e in np.arange(8) * .001:  # one flight, a quarter of a frame of shutter
            u = (t - go - e) / dur
            if not 0 <= u < 1: continue
            w = u * u * (3 - 2 * u) if s.get("logo") else u ** 1.6; mid = q.mean(0); end = np.float32(to) + (jit[1:] - .5) * size * .5; bend = (mid + end) / 2 + np.float32([(jit[1] - .5) * 260, -170 - 160 * jit[2]])
            p = (1 - w) ** 2 * mid + 2 * w * (1 - w) * bend + w * w * end; own = max(8, float(np.ptp(q, 0).max())); big = (own + (max(own, size * .16) - own) * min(1, w * 2.5)) * (1 - .65 * w ** 3)
            flat = np.float32([[-.5, -.5], [.5, -.5], [.5, .5], [-.5, .5]]) * big; spin = (jit[1] - .5) * 2.4 * w * (1 - w); R = np.float32([[np.cos(spin), np.sin(spin)], [-np.sin(spin), np.cos(spin)]])
            m = min(1, w * 3); hang(fly, tex, p + (q - mid) * (1 - m) + (flat @ R) * m, 1 / 8, 1.25, True)
    if sky is not None: a = np.clip(sky[..., 3:], 0, 1); img[:] = img * (1 - a) + sky[..., :3] * a / np.maximum(sky[..., 3:], 1e-4)
    return left / n
TEX = None

TR = TURN = None
def frame(f, cut):
    load(); s = next((s for s in SHOTS if s["at"][0] <= f < s["at"][1]), None)
    if s is None: return np.zeros((1080, 1920, 3), np.uint8)
    f0, f1 = s["at"]; u = (f - f0) / (f1 - 1 - f0); t = (f - f0) / FPS; bg = plate(s, u)
    if s.get("empty"):
        x, y, k, g = TR[s["id"]][round(u * (s["b"] - 1 - s["a"]))]; lit = bg / max(g, .05); windows(lit, s, f, t, (x, y, k), None, 0); lit = np.clip(lit, 0, 1) * g
        return finish(1 - (1 - lit) * (1 - np.clip(fat(np.maximum(0, lit - bg - .1), 9) * .8, 0, 1)), f)
    look = "clear" if cut == "glass" else s.get("look", "graphite")
    if s.get("logo"):
        # The city goes dark and the glass keeps the daylight. In the cut that changes, the daylight becomes a lamp.
        c, a = cube(f, "clear"); burn = step(t, 4.7, 6.2) if look == "lantern" else 0
        if burn: c2, a2 = cube(f, look); c = c * (1 - burn) + c2 * burn; a = a * (1 - burn) + a2 * burn
        if look == "clear": c[:835] *= 1 + .22 * step(t, 4.7, 6.2)
        show = step(t, 1.4, 3.0); p = (1 - (1 - min(1, u * 2)) ** 2) * (s["b"] - 1 - s["a"]); i = int(p); T = np.array(TR["logo"]); x, y, k, _ = T[i] + (T[min(i + 1, len(T) - 1)] - T[i]) * (p - i)
        words = np.zeros((1080, 1920), np.float32); words[835:] = a[835:]; on = np.where(words > 0, words, a * show)[..., None]; c = np.where(words[..., None] > 0, c, c * show)
        glow = fat(c * (words[..., None] == 0), 150); bg = bg * ((1 - .72 * step(t, .2, 3.6)) * (1 - step(t, 4.9, 5.5)) + glow * step(t, 3.4, 5.2) * (.55 + .50 * burn)); out = bg * (1 - on) + c + glow * np.float32([.5, .75, 1]) * .10 * burn  # what light there is comes from the cube
        lit = out.copy(); windows(lit, s, f, t, (x, y, k), (962, 440), 470); lit = 1 - (1 - np.clip(lit, 0, 1)) * (1 - np.clip(fat(np.maximum(0, lit - out - .05), 10) * 1.1, 0, 1))
        return finish(lit, f, step(t, 12.2, 11.1))
    c, a = cube(f, look)
    if "c" not in s:  # someone using it: in front, with the city out of focus
        if f0 < 502: v = step(t, 0, .3) * (1 if f1 == 502 else step(t, (f1 - f0) / FPS, (f1 - f0) / FPS - .3)); a, c = a * v, c * v
        bg = street(s, f, bg)
        if s["id"] == "grate": halo = (fat(a, 120) * step(t, .24, .36))[..., None]; bg = bg * (1 + halo * np.float32([.5, 1.8, .5])) + halo * np.float32([.05, .13, .03])  # all green
        edge = np.clip(fat(1 - a, 9) * 1.6, 0, 1)[..., None] * a[..., None]
        if look == "clear": return finish(bg * (1 - a[..., None]) + c, f)
        return finish(bg * (1 - a[..., None]) + c * .97 + fat(bg, 60)[:, ::-1] * a[..., None] * .09 + edge * fat(bg, 24) * .12, f)
    x, y, k, g = TR[s["id"]][round(u * (s["b"] - 1 - s["a"]))]
    bright = 1 + max((.45 if b in CUTS else .2) * np.exp(-(f - b) / 3) for b in BEATS + [-99] if b <= f)  # the text flares on the beat
    if look == "graphite": c = c * bright * g
    near = fat(bg, 90); air = near * a[..., None]; haze = s["haze"] * (0 if look == "hairline" else .5); c = c * (1 - haze) + air * haze
    edge = np.clip(fat(1 - a, 9) * 1.6, 0, 1)[..., None] * a[..., None]; c = c + edge * fat(bg, 24) * (.16 if look == "graphite" else 0)   # light wraps the edges
    if "sky" in s: 
        m = sky(bg, s, g); near_edge = blur(cv2.dilate(m, np.ones((9, 9), np.uint8)), 1.5) * a
        bg = bg * (1 - near_edge[..., None]) + cv2.erode(bg, np.ones((7, 7), np.uint8)) * near_edge[..., None]  # take the old sky off the buildings' edges
        c, a = c * m[..., None], a * m
    if "shadow" in s:
        sx, sy, w, h, o = s["shadow"]; sh = np.zeros((1080, 1920), np.float32); dx, dy = x - s["c"][0], y - s["c"][1]
        cv2.ellipse(sh, (int(sx + dx), int(sy + dy)), (int(w * k / 2), int(h * k / 2)), 0, 0, 360, 1.0, -1); bg = bg * (1 - o * fat(sh, 34))[..., None]
    out = bg * (1 - a[..., None]) + c
    windows(out, s, f, t, (x, y, k), (x, min(y, 420)), s["s"])
    glow = fat(np.maximum(0, out - bg * (1 - a[..., None]) - .45), 7); return finish(1 - (1 - np.clip(out, 0, 1)) * (1 - np.clip(glow * .5, 0, 1)), f)
def finish(x, f, fade=1.0):
    n = np.random.default_rng(f).standard_normal((540, 960), np.float32); n = cv2.resize(n, (1920, 1080)) * .007
    x = np.clip(x, 0, 1); return (np.clip((x + n[..., None] * (x > .004)) * fade, 0, 1) * 255 + .5).astype(np.uint8)
def raw(job): return frame(*job).tobytes()
def still(job): return frame(*job)

# The music plays straight to 30.5 s, then joins Niko's last line, then the last swell.
MIX = ("[1:a]asplit=3[p][q][r];[p]atrim=0:31.05,afade=t=out:st=30.55:d=0.5[a];[q]atrim=39.25:44.10,asetpts=PTS-STARTPTS,afade=t=in:d=0.3,afade=t=out:st=4.6:d=0.25,adelay=30520:all=1[b];"
       "[r]atrim=46.30:55.60,asetpts=PTS-STARTPTS,afade=t=in:d=0.25,afade=t=out:st=6.2:d=1.3,adelay=35170:all=1[c];[a][b][c]amix=inputs=3:normalize=0:duration=longest[m]")
if __name__ == "__main__":
    cmd, args = sys.argv[1], sys.argv[2:]
    with Pool(6) as pool:
        if cmd == "track":  # all shots, or only the ones named
            old = json.load(open(D + "/track.json")) if args else {}
            json.dump(old | dict(pool.map(track, [BY[a] for a in args] or [s for s in SHOTS if "c" in s], 1)), open(D + "/track.json", "w"))
        if cmd == "still":
            for f, im in zip(args[1:], pool.map(still, [(int(f), args[0]) for f in args[1:]], 1)): cv2.imwrite(f"{D}/still-{args[0]}-{int(f):04d}.png", im)
        if cmd == "behind": os.makedirs(D + "/behind", exist_ok=True); pool.map(behind, map(int, args), 4)
        if cmd == "film":
            ff = subprocess.Popen(["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", "1920x1080", "-r", "30000/1001", "-i", "-", "-i", D + "/trailer.mp4", "-filter_complex", "[0:v]scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[v];" + MIX, "-map", "[v]", "-map", "[m]",
                "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-c:a", "aac", "-b:a", "256k", "-t", str(J["frames"] / FPS), "-movflags", "+faststart", f"{HERE}/out/things-will-be-different-{args[0]}.mp4"], stdin=subprocess.PIPE)
            for b in pool.imap(raw, [(f, args[0]) for f in range(J["frames"])], 4): ff.stdin.write(b)
            ff.stdin.close(); sys.exit(ff.wait())
