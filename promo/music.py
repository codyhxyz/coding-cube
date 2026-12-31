# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "scipy"]
# ///
"""Original music, all synthesized, cut to the films. uv run music.py one|which out.wav"""
import sys, numpy as np
from scipy.io import wavfile
from scipy.signal import butter, sosfilt, fftconvolve
SR = 48000; rng = np.random.default_rng(3)
which, out = sys.argv[1:3]
# seconds: end, the reveal (full groove starts), camera arrivals (a click each), the end card
F = {"one": (21, 2.0, [6.5, 9.0, 11.5], 16.0), "which": (17.5, 5.0, [7.4, 9.0], 13.0)}[which]
END, DROP, HITS, CARD = F
N = int(SR * END); mix = np.zeros((2, N)); wet = np.zeros((2, N))
hz = lambda m: 440 * 2 ** ((m - 69) / 12)
def put(bus, x, t, g=1.0, pan=0.0):
    i = int(t * SR); x = np.atleast_2d(x); x = np.repeat(x, 2, 0) if x.shape[0] == 1 else x
    n = min(x.shape[1], N - i)
    if n > 0 and i >= 0: bus[:, i:i+n] += x[:, :n] * g * np.array([[1 - max(0, pan)], [1 + min(0, pan)]])
T = lambda s: np.arange(int(SR * s)) / SR
def filt(x, f, kind): return sosfilt(butter(2, f, kind, fs=SR, output="sos"), x)
t = T(.36); KICK = np.tanh(1.8 * np.sin(2*np.pi*(48*t + 3.2*(1-np.exp(-34*t)))) * np.exp(-9*t)) * np.minimum(1, (.36-t)/.03)
t = T(.05); HAT = filt(rng.standard_normal(t.size), 8500, "high") * np.exp(-90*t)
t = T(.09); KEY = filt(rng.standard_normal(t.size), [1500, 5200], "band") * np.exp(-110*t)          # a keyboard key
t = T(2.2); BOOM = np.sin(2*np.pi*np.cumsum(34 + 50*np.exp(-5*t))/SR) * np.exp(-2.1*t)
def pluck(m, s=.5):
    t = T(s); f = hz(m); return np.sin(2*np.pi*f*t + 1.7*np.exp(-20*t)*np.sin(4*np.pi*f*t)) * np.exp(-8*t) * np.minimum(1, t/.002)
def pad(ms, s):
    t = T(s); x = sum(np.sin(2*np.pi*hz(m)*d*t + rng.random()*6) + .3*np.sin(4*np.pi*hz(m)*d*t) for m in ms for d in (.997, 1.003)); return x * np.minimum(1, t/.5) * np.minimum(1, (s-t)/.5) / len(ms)
CH = [[50, 57, 60, 65], [46, 53, 58, 65], [53, 57, 60, 67], [48, 55, 60, 64]]   # Dm Bb F C, a bar (2 s) each
bar = lambda x: CH[int((x - DROP) // 2) % 4]
# typing before the reveal, one lonely note
for x in np.cumsum(rng.uniform(.06, .17, 200)):
    if x < DROP - .15: put(mix, KEY, x, .30 * rng.uniform(.5, 1), rng.uniform(-.3, .3))
for x in np.arange(0, DROP, 1.0): put(mix, pluck(62, .9), x, .16); put(wet, pluck(62, .9), x, .16)
if which == "which":                                             # each window that pops to the front
    for x, m in zip([0, .75, 1.5, 2.25, 3, 3.5, 4], [62, 61, 62, 61, 62, 63, 61]): put(mix, pluck(m-12, .3), x, .30); put(mix, KEY, x, .5)
s = .9; t = T(s); RISE = filt(rng.standard_normal(t.size), [600, 6000], "band") * (t/s)**3; put(mix, RISE, DROP - s, .22)
put(mix, BOOM, DROP, .85)
for x in np.arange(DROP, CARD - .01, 2.0):
    c = bar(x); put(wet, pad(c, 2.5), x, .10); put(mix, pad(c, 2.5), x, .07)
for i, x in enumerate(np.arange(DROP, CARD - .01, .5)):
    put(mix, KICK, x, .62); put(mix, HAT, x + .25, .13, .2)
    t = T(.42); f = hz(bar(x)[0] - 12); put(mix, np.tanh(1.5*np.sin(2*np.pi*f*t)) * np.exp(-5*t) * np.minimum(1, t/.01), x + .25, .34)
for i, x in enumerate(np.arange(DROP, CARD - .01, .125)):
    m = bar(x)[[0, 2, 3, 1, 2, 3, 1, 2][i % 8]] + 12; p = .5 * (-1)**i
    if i % 8 not in (3, 6): put(mix, pluck(m, .35), x, .115, p); put(wet, pluck(m, .35), x, .10, p)
for x in HITS: put(mix, BOOM, x, .30); put(mix, KEY, x, .5); put(wet, pluck(81, .8), x, .16)
put(mix, BOOM, CARD, .8)
for k, m in enumerate([50, 57, 65, 69, 74]): put(mix, pluck(m, 2.4), CARD + k*.06, .17); put(wet, pluck(m, 2.4), CARD + k*.06, .22)
put(wet, pad([50, 57, 65, 69], END - CARD), CARD, .13)
t = T(1.8); ir = rng.standard_normal((2, t.size)) * np.exp(-3.4*t); ir /= np.sqrt((ir**2).sum(1, keepdims=True))
mix += .55 * np.stack([fftconvolve(wet[c], ir[c])[:N] for c in range(2)])
tail = np.minimum(1, (END - np.arange(N)/SR) / 1.2); mix = np.tanh(mix * 1.1) * tail
mix *= .84 / np.abs(mix).max(); wavfile.write(out, SR, (mix.T * 32767).astype(np.int16)); print(out, END, "s")
