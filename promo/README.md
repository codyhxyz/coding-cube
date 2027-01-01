# Promo

Three films and eight stills. The page being filmed is the real one, `public/`, as `npm start` serves it. In the first two films and the stills, the terminals replay a recording of real sessions: four Claude Code agents, a test board, and a live diff, working on the small repo in `tinymark/`.

| Film | Length | The idea |
|---|---|---|
| `which-window` | 17.5 s | Six windows in a pile lay themselves flat, then fold into a cube. The tests are on top. |
| `one-agent` | 21 s | One terminal, then the cube it belongs to, then where each job lives. |
| `things-will-be-different` | 42.8 s | A city where every window is a terminal, and one cube that takes them all in. Give Claude a job, look in on the others, watch the tests go green. In Liberty City, to GTA IV's first trailer. Two cuts: `-glass` and `-looks`. **Draft, not licensed: see below.** |

The first two come in `wide` (1920x1080) and `tall` (1080x1350), at 60 fps with music. Their music is synthesized by `music.py`, so there is nothing to license.

```bash
(cd .. && npm ci)  # the page's own libraries
npm install
npm run which     # or: node which.mjs tall
npm run one
npm run stills
```

Output goes to `out/`, which is not committed. Needs `ffmpeg` and `uv`.

## Things Will Be Different

The trailer's picture and sound belong to Rockstar and its licensors. They are downloaded to `out/`, never committed, and need clearing or replacing before this film is published.

```bash
yt-dlp -f "bv*[ext=mp4]+ba[ext=m4a]" --merge-output-format mp4 -o out/gta/trailer.mp4 "https://www.youtube.com/watch?v=M80K51DosFo"
ffmpeg -i out/gta/trailer.mp4 -t 56.2 -an -c:v libx264 -preset veryfast -crf 8 -g 1 -pix_fmt yuv420p out/gta/intra.mp4
uv run gta.py track     # follow the trailer's camera; name shots to redo only those
node gta.mjs              # film the cube in every look a shot needs; name shots or frames to redo only those
uv run gta.py film glass  # put the city behind it, cut the music, encode
uv run gta.py film looks
```

The story: terminals light up across the city until it is all windows. Six of them fold into a cube, and someone works. Each time we see the city, more windows leave it for the cube. At the end they all go, the city turns dark, and the last of the daylight is inside the cube.

Under that, one agent is stuck. The tests are always on top, and each look at them is quicker than the last. Three keep failing until that agent finishes.

The two cuts are the same film with different cubes:

- **`glass`:** Clear in every shot.
- **`looks`:** Graphite whenever someone is using it. Hairline over the Libertee sign and the Statue of Liberty, drawn in ink on the sky. Clear from the Empire State on. Lantern at the end: the city goes dark and the cube is the light.

Clear is drawn by `glass.glsl` instead of the app's own glass, because the app's has a dark room behind it and this one has a city. `gta.py behind` makes the picture it looks through: the shot without the buildings that stand in front of the cube, with the sky filled in where they were.

`gta.json` has one line per shot: when it cuts, which look it has and what is behind it. There are two kinds:

- **The cube in the city,** behind the buildings, running a busy log. The first city shot has no cube yet. `gta-windows.json` says where each building's walls are, so terminals can hang on them and leave on the pulse.
- **Someone using it,** in front, with the city out of focus. Twelve shots, in `gta-use.mjs`: what the hand does, and which part of `session.json` is on screen. They run in order through one session, from the first prompt to 27 passing tests. The city behind turns with the hand.

Cuts are on the music's beat and turns land on its pulse, four a second. The trailer's own cuts wander up to 0.13 s from the beat, so copying them made turns look late. The music plays straight to 30.5 s, then holds under the skyline and joins "Perhaps here, things will be different" and the last swell.

## What is staged

- The glass is the film's own. The app's Clear refracts a dark studio, not the place it is in.
- Hairline's heavy edge means a terminal is waiting for you. In the city it is set by hand.
- The pile of windows, the fold, and every window in the city are drawn for the film. The app starts as a cube with six terminals.
- The camera and the pointer move on a script, and the recording plays faster than real time. Turning and focusing use the app's own speeds.
- Everything on the faces is real output, except the log on the cube in the city and on some of the city's windows, which is generated. `record.mjs` makes a new recording and spends tokens.
