# Promo

Three films and eight stills. The page being filmed is the real site build. In the first two films and the stills, the terminals replay a recording of real sessions: four Claude Code agents, a test board, and a live diff, working on the small repo in `tinymark/`.

| Film | Length | The idea |
|---|---|---|
| `which-window` | 17.5 s | Six windows in a pile lay themselves flat, then fold into a cube. The tests are on top. |
| `one-agent` | 21 s | One terminal, then the cube it belongs to, then where each job lives. |
| `things-will-be-different` | 41.6 s | Eighteen things to do with a cube, in Liberty City, to GTA IV's first trailer. **Draft, not licensed: see below.** |

The first two come in `wide` (1920x1080) and `tall` (1080x1350), at 60 fps with music. Their music is synthesized by `music.py`, so there is nothing to license.

```bash
npm install
npm run site      # build the page that gets filmed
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
node gta.mjs            # film the cube on a transparent page; name shots or frames to redo only those
uv run gta.py film      # put the city behind it, cut the music, encode; `still 520 577` for stills
```

`gta-shots.mjs` has one entry per shot: what is on each face, how the cube turns, what the hand does. `gta.json` has the cuts and the city behind them.

- **Cut on the music, not on the trailer.** The strings are steady, four pulses a second, but the trailer's own cuts wander up to 0.13 s either side of the beat. Copying them made the turns look late. Every cut is now on a beat, and every turn, keypress and reply on a pulse.
- **One idea a shot.** Each is a different way to use the cube, and most are a second long, so it has to read at a glance. The cube is in front in all but two.
- **A face keeps its job.** You talk to Fore, Crown has the tests, Port has the diff, for the whole film. The Crown that caught the agent out at 6 s is the one that goes green at 30 s.
- **Music:** the trailer straight through to 30.5 s, then Niko's "Perhaps here, things will be different", then the last swell.

## What is staged

- The pile of windows and the fold are drawn for the film. The app starts as a cube.
- The camera moves on a script, and the recording plays faster than real time.
- In the first two, everything on the faces is real output. `record.mjs` makes a new recording and spends tokens.
- In `things-will-be-different` the agents' lines are written and the city is composited in. The bar chart is this repo's first 50 commits by hour. Turning, throwing, clicking a face, see-through faces and six to ten sides are in the app; going inside the cube is not.
