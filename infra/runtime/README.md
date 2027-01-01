# infra/runtime/

The container image the cloud cube runs in: one AgentCore microVM holding Herdr, the
faces' shells, and `src/server/agentcore.js` answering `/ping`, `/invocations` and `/ws`
on port 8080. Nothing is deployed from it now
(checked 2027-01-01). It started as the AgentCore spike, and the
spike's plan and measurements stay in [`../../spike/`](../../spike/) as the record of how
these choices were made.

```
Dockerfile          linux/arm64, Ubuntu 24.04, node-pty built from source; under 2 GB and 53 layers
bin/cube-face       the platform-spawned shell execs into this to become face N
bin/cube-wait-face  blocks until the gateway has a live terminal for a face, prints its id
bin/cube-window     face N's window: a whole Herdr client aimed at its Face N home tab
herdr-config.toml   seeded to ~/.config/herdr/config.toml (pane history on)
finch.sh            build / run / restart / logs locally; `push` uploads to ECR
```

The AWS side lives beside the multi-user scripts in [`../aws/`](../aws/):

```
create-runtime.sh      ECR repo, execution role, agent runtime (and its updates)
create-efs.sh          the EFS file system and access point mounted at /mnt/workspace
create-egress.sh       VPC egress for the microVM (NAT gateway, or CUBE_NAT_MODE=instance)
create-minter-user.sh  the IAM user that can invoke this runtime and open shells, nothing else
runtime-lib.sh         helpers shared by create-runtime.sh and create-user-workspace.sh
codebuild-project.json the no-VM build path (CodeBuild ARM64), minutes per cycle instead of seconds
```

Every script prints its plan, takes `--dry-run`, refuses on the wrong account and prints its
own teardown. Anything that mutates AWS or bills asks first.

## Build and run locally

Free, and no AWS calls. Needs [Finch](https://github.com/runfinch/finch)
(`brew install --cask finch && finch vm init`) or any linux/arm64 builder.

```bash
finch vm start
sh infra/runtime/finch.sh build     # fails loudly above ~1.8 GB, under the 2 GB hard cap
sh infra/runtime/finch.sh start     # binds 8080, mounts ~/.coding-cube-spike/workspace -> /mnt/workspace
node spike/harness/local.mjs        # the Phase 0 checks: boot, faces, restore, busy /ping
```

## Ship an image

```bash
sh infra/runtime/finch.sh push      # [MUTATES AWS] ECR push
sh infra/aws/create-runtime.sh      # [MUTATES AWS] create, or roll the runtime to the new image
```

Rolling the runtime creates a new runtime version. Files on EFS (`/mnt/workspace`) survive
that: measured across v1 → v2 → v3 in `spike/RESULTS.md`. What does not survive is any live
process, and anything written outside `/mnt/workspace`. AgentCore's *managed* session
storage, which the spike started on, is wiped on every version update, which is the
reason EFS is used.

The AWS resource names still say `spike` (`coding-cube-spike` ECR repo, the
`coding_cube_spike` default runtime name). They are names of live resources, and renaming
them means recreating them.

## Cost

$0.0895 per vCPU-hour and $0.00945 per GB-hour, billed per second while the microVM is
alive, measured at about $0.22/hour awake at 2 vCPU / 4 GB. Billing stops when the microVM
terminates, not when typing stops: `/ping` reports `HealthyBusy` while a coding agent
works, and the runtime's idle timeout ends the session after that.
