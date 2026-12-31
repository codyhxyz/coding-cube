# Promo

Three films and eight stills. The page being filmed is the real site build. In the first two films and the stills, the terminals replay a recording of real sessions: four Claude Code agents, a test board, and a live diff, working on the small repo in `tinymark/`.

| Film | Length | The idea |
|---|---|---|
| `which-window` | 17.5 s | Six windows in a pile lay themselves flat, then fold into a cube. The tests are on top. |
| `one-agent` | 21 s | One terminal, then the cube it belongs to, then where each job lives. |
| `things-will-be-different` | 55.8 s | The cube in Liberty City, cut for cut with GTA IV's first trailer. **Draft, not licensed: see below.** |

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
uv run gta.py track     # follow the trailer's camera; name shots to redo only those
node gta.mjs            # film the cube on a transparent page; frame numbers for stills
uv run gta.py film      # key out the skies, put the cube behind the city, encode
```

`gta.json` has one line per shot: where the cube sits, how it turns, and how bright that sky is. How the trailer cuts, which is what the film copies:

- **0 to 16 s:** four slow shots, each fading up from black and back. The text ticks over at eight lines a second.
- **16.75 s:** the orchestra lands and it cuts on every beat, 0.8 to 1.1 s apart, for fourteen shots. Each cut turns the cube, and the text comes in four hits a beat.
- **30.5 s:** the beat drops out. Long shots again, and one real dissolve into the skyline.
- **47 s:** the IV draws itself over the skyline, then everything outside it goes dark. Here the cube does that.

## What is staged

- The pile of windows and the fold are drawn for the film. The app starts as a cube.
- The camera moves on a script, and the recording plays faster than real time.
- In the first two, everything on the faces is real output. In `things-will-be-different` it is a stress-test log. `record.mjs` makes a new recording and spends tokens.
