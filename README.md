# Coding Cube

A rotatable workspace for six shells. It runs with ordinary local shells out of the box, or makes every face a whole Herdr window onto your running session.

## Run

```bash
npm install
npm start
```

`npm start` opens <https://codingcube.codyh.xyz> with a pairing code. Click a face and type: each face starts an ordinary shell in the current directory. Terminals and files remain on the computer running `npm start`. If the hosted page cannot connect, open <http://127.0.0.1:8064/>.

The pairing code is stored in `~/.coding-cube/token`, so devices you have paired stay paired across restarts. Rotate it with `npm start -- --rotate-token`. To put it on a phone, run `coding-cube pair` and scan the QR — see [On a phone](#on-a-phone).

To use another working directory or a local-only custom port:

```bash
CODING_CUBE_WORKDIR="$PWD" npm start
PORT=8070 CODING_CUBE_OPEN=0 npm start
```

To use persistent Herdr terminals instead of disposable shells:

```bash
CODING_CUBE_HERDR=herdr npm start
CODING_CUBE_HERDR=herdr CODING_CUBE_WORKSPACE="My Cube" npm start
```

In Herdr mode each face is a full Herdr client — sidebar, tabs and split panes, mouse
and keyboard — so a face can go anywhere in the session, and every face keeps its own
place (Herdr 0.9 or later; 0.8 moves every client together). A face opens on its own
`Face N` tab in the workspace, which Herdr mode creates idempotently when missing;
existing tabs and unrelated workspaces are left alone. `ctrl+b` is Herdr's prefix as
usual, and the phone key row carries a `^b` key for it.

## In the cloud

The six faces can run on an AWS Bedrock AgentCore runtime instead of this machine —
files on EFS at `/mnt/workspace`, compute billed only while it is awake, and the whole
cube asleep when it is idle.

Nothing to run. Open <https://codingcube.codyh.xyz> and pick **Cloud** in Computers.

### The cloud connection on its own

```bash
coding-cloud
```

A shell on the cloud workspace, in the terminal you typed it into, from any directory.
The cube does not come into it: the rotating six-shell GUI is a separate module that
happens to reach the same machine, and this needs none of it — no browser, no gateway, no
pairing code. This process holds the AWS credentials, so it signs its own shell URL and
connects straight to AgentCore, which is the one thing a browser cannot do and the whole
reason the website needs a minter.

`npm run shell` is the same thing from a checkout. The `coding-cloud` command is one line in
`~/.local/bin`:

```sh
#!/bin/sh
exec node /path/to/coding-cube/src/cli/cloud-shell.js "$@"
```

Name the runtime and the profile once; both are remembered under `~/.coding-cube`, and
every run after is the bare word:

```bash
CUBE_AWS_PROFILE=coding-cube coding-cloud --runtime-arn arn:aws:bedrock-agentcore:us-east-1:808175385344:runtime/coding_cube_nat-3RJI162JL3
coding-cloud --face 5                                    # face 1 by default; 1..10
```

`--face N` is not a second kind of terminal. It opens the same Herdr window the cube's
face N shows, so work started here is already on the cube when the cube is next
opened — and a face open in a browser cannot also be open here, because AgentCore gives
one shell id to one client (close 4000). Pick a face the browser is not using.

`ctrl-]` detaches. The shell keeps running in the cloud; so does anything running in it.

Files live on `/mnt/workspace/work`, which is **one filesystem for the whole runtime** —
a different session id lands in the same files, so there is no way to strand work by
arriving with the wrong id. It is EFS, so it survives sleep, restarts and image redeploys
(measured across three runtime versions in `spike/RESULTS.md`). Live processes do not
survive a redeploy, and nothing written outside `/mnt/workspace` does.

The page is public; the cloud is not. Pair a browser once with
`https://codingcube.codyh.xyz/#token=<pairing code>` and it stays paired — the same pairing
code the local gateway uses, kept in `localStorage`, with nothing to sign in to and nothing
that expires.

The minting API is served from that origin as Cloudflare Pages Functions
(`site/functions/`), so the page and the thing that signs its shells are the same origin.
That is not a convenience: a browser cannot hold AWS credentials, so something
server-side has to sign one short-lived shell URL per face per reconnect, and an `https`
page cannot fetch `127.0.0.1` at all. Any design where the signer lives on your laptop
makes the website a decoration.

Configuring a deployment is [`site/README.md`](site/README.md) — three secrets.

### Running the minter locally instead

`npm start` with a runtime ARN still serves the same three endpoints on `127.0.0.1:8064`,
which is the path to use when changing them:

```bash
CUBE_RUNTIME_ARN=arn:aws:bedrock-agentcore:us-east-1:808175385344:runtime/coding_cube_nat-3RJI162JL3 \
CUBE_AWS_PROFILE=coding-cube \
npm start
```

A page served from there mints from its own origin rather than the hosted one — see
`resolveCloudBase()` — so a local minter always wins over the deployed one while it is
running. `npm run cloud` is the same thing with a loud error instead of a silent local
start when the ARN is missing.

### The AWS profile

`CUBE_AWS_PROFILE` names a profile whose credentials do not expire. Without one the
server falls back to the default chain, which for `aws login` means it stops minting
roughly once a day: every face reports `AWS login required`, stops reconnecting, and
waits for you to run `aws login` and press **Retry**.

To create a user that can do exactly two things — invoke that one runtime and open
shells on it — and store its key in the profile:

```bash
sh infra/aws/create-minter-user.sh --dry-run   # read-only; prints the policy
sh infra/aws/create-minter-user.sh             # asks before it mutates AWS
```

It creates nothing else and can delete nothing, which matters because the key sits in
plaintext in `~/.aws/credentials`. The script prints its own teardown.

The runtime itself — its image, and `create-runtime.sh`, `create-efs.sh` and
`create-egress.sh` — is [`infra/runtime/README.md`](infra/runtime/README.md).
`spike/RESULTS.md` is what was measured before any of it shipped.

## Layout

```
public/          the cube: everything a browser runs, served as-is
src/server/      the gateway (`npm start`): PTYs, Herdr, pairing, and the loopback minter
src/server/agentcore.js  the same gateway's entrypoint inside the cloud microVM
src/cli/         `coding-cube pair` and `coding-cloud`
src/shell-client.mjs     AgentCore SigV4 presign + shell protocol; shared by every minter
src/minter-contract.js   the response shapes every minter returns
site/            Cloudflare Pages: the public build plus the minting Functions
infra/runtime/   the cloud image (live)
infra/aws/       AWS scripts: the live single-operator runtime, and the unrun multi-user plane
infra/lambda/    the multi-user minter (written, not deployed; see MULTI_USER.md)
spike/           the AgentCore spike: plan, harnesses, and measured results (history)
tests/           smoke.mjs, the end-to-end check
```

## Controls

- Drag to orbit the cube
- Click a face, press its number, or use the unfolded cube in the corner to step into it
- Or just start typing: with no face in use, keys go to the one in front, and the arrow keys turn the cube
- Type directly into the focused terminal
- Pinch or scroll to zoom
- Move the pointer to nudge the cube's drift
- Adjust the number of faces, their opacity, or the drift in Settings
- Turn on Air swipe in Settings (where WebGPU is available), raise an open hand, and swipe to move between faces
- Tap away from the cube, or press `Shift+Esc`, to step back — plain `Esc` belongs to the terminal

## On a phone

Phones get the same six shells, not a preview.

```bash
coding-cube pair          # or: npm run pair
```

That prints a QR in the terminal. Point the phone's camera at it, tap the link, and the phone is paired — the link carries the address and the pairing code, so nothing gets typed on the phone. That was the whole problem: a pairing code is 32 random characters.

It picks where to send the phone, and probes the address before printing it:

| | Reaches the phone on | Needs |
| --- | --- | --- |
| **Cloud** | any network, cellular included | the cloud's pairing code on this machine |
| **This computer, over Tailscale** | any network the phone is on | `--expose`, and this machine awake |
| **This computer, on your Wi-Fi** | the same Wi-Fi | `HOST=0.0.0.0`, and this machine awake |

The cloud comes first because it keeps working after the laptop closes. Pin the answer with `--cloud` or `--local`. When nothing can be reached, it says which of the three is missing what, rather than printing a QR that fails on the phone where there is nothing to read.

The QR carries a bearer credential: whoever photographs the terminal gets shells. That is the pairing code's blast radius either way — it was already in a browser's `localStorage` — and `coding-cube pair --new-code` mints a fresh one, sets it on the Pages project, and unpairs everything at once.

The cloud's code is a Cloudflare secret and Cloudflare will not read one back, so a machine that has never held it can either be given it (`coding-cube pair --cloud` prompts once, stores it in `~/.coding-cube/cloud-token`) or replace it (`--new-code`).

### Direct exposure

With Tailscale installed on both devices under the same account:

```bash
npm start -- --expose
```

That binds to your tailnet address and prints a link like `http://mymac.tail1234.ts.net:8064/#token=…`. Open it on the phone — the link carries both the address and the pairing code — and you are connected. Nothing else to configure: no certificate, no `tailscale serve`, no port forwarding. `coding-cube pair` finds this address on its own.

Once connected, tap a face to focus it and the keyboard comes up. A key row above the keyboard carries `esc`, `tab`, a sticky `ctrl`, `^b` (Herdr's prefix), arrows, and paste. Tap away from the cube to release.

To reach terminals through the hosted cube, use Tailscale Serve. The gateway
stays on loopback while Tailscale provides TLS and authenticated identity:

```bash
CODING_CUBE_TAILSCALE=serve \
CODING_CUBE_TAILSCALE_USERS="you@example.com" \
CODING_CUBE_GATEWAY_ONLY=1 \
CODING_CUBE_HERDR=herdr npm start
```

`CODING_CUBE_GATEWAY_ONLY=1` keeps the visual app on the hosted site; that process
serves only health and terminal WebSockets.

The hosted cube can then connect without a pairing prompt on devices signed into
that tailnet. `CODING_CUBE_TAILSCALE_USERS` is an optional comma-separated allowlist;
a request outside it can still use the ordinary pairing-code path. Serve strips
spoofed identity headers before forwarding requests to the loopback gateway.

Direct exposure remains opt-in with `--expose`. It binds only the tailnet
interface, never the LAN or public internet.

## Verify

```bash
npm run check     # site build + smoke + infra/verify.mjs; CI runs the same on every push,
                  # and a green push to main deploys the site (site/README.md)
```

`npm run smoke` and `node infra/verify.mjs` run the halves on their own.

Air swipe is off by default and only offered where WebGPU is. hunch (vendored at `public/vendor/hunch/`) runs EmbeddingGemma 2 in a browser worker to see a raised open hand, and frame differences read the swipe; camera frames never leave the tab. Its 580 MB of weights are downloaded once, from R2 at `models.codyh.xyz`, and kept in Cache Storage. To change what it recognises, edit and rerun `scripts/air-swipe/embed-prompts.py`.

The server binds to loopback by default because every terminal is a real shell with access to the configured working directory.
