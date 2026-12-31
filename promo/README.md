# Promo

Two films and eight stills. The page being filmed is the real site build, and the terminals replay a recording of real sessions: four Claude Code agents, a test board, and a live diff, working on the small repo in `tinymark/`.

| Film | Length | The idea |
|---|---|---|
| `which-window` | 17.5 s | Six windows in a pile lay themselves flat, then fold into a cube. The tests are on top. |
| `one-agent` | 21 s | One terminal, then the cube it belongs to, then where each job lives. |

Each comes in `wide` (1920x1080) and `tall` (1080x1350), at 60 fps with music. The music is synthesized by `music.py`, so there is nothing to license.

```bash
npm install
npm run site      # build the page that gets filmed
npm run which     # or: node which.mjs tall
npm run one
npm run stills
```

Output goes to `out/`, which is not committed. Needs `ffmpeg` and `uv`.

## What is staged

- The pile of windows and the fold are drawn for the film. The app starts as a cube.
- The camera moves on a script, and the recording plays faster than real time.
- Everything on the faces is real output. `record.mjs` makes a new recording and spends tokens.
