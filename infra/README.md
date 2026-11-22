# infra/

Two things live here, and only one of them is running.

## Live: the single-operator cloud

The microVM image and the scripts that built the runtime the hosted cube talks to today.
[`runtime/README.md`](runtime/README.md) is the runbook.

```
runtime/                       Dockerfile, the cube-face/cube-window shims, herdr config, finch.sh
aws/create-runtime.sh          ECR repo, execution role, agent runtime
aws/create-efs.sh              EFS file system + access point at /mnt/workspace
aws/create-egress.sh           private subnets + NAT for the VPC-mode runtime
aws/create-minter-user.sh      the IAM user whose key the Pages Functions sign with
aws/runtime-lib.sh             shared helpers (covered by tests/smoke.mjs)
aws/runtime-*.json             the execution role's trust and inline policy
aws/codebuild-project.json     the no-VM image build path
```

## Written, never run: the multi-user control plane

Architecture, cost and the isolation argument are in [`../MULTI_USER.md`](../MULTI_USER.md).
None of these scripts has been run.

```
aws/create-identity.sh         Cognito user pool + app client (invite only, PKCE, no secret)
aws/create-workspace-table.sh  DynamoDB user_id -> workspace_id -> runtime / access point / session
aws/create-mint-api.sh         IAM role, Lambda, HTTP API + Cognito JWT authorizer. Also the redeploy.
aws/create-user-workspace.sh   one user's access point, execution role, runtime and registry row
aws/harden-efs.sh              EFS file system policy: access-point-scoped mounts only. --rollback
lambda/mint.mjs                The handler. The entire security boundary; read its header first.
lambda/jwt.mjs                 Cognito RS256 verification, JWKS cached, alg pinned
lambda/sigv4.mjs               SigV4 presign + header auth on node:crypto
lambda/workspaces.mjs          GetItem / UpdateItem. One read, keyed on the verified sub
policies/                      Trust and inline policies, static ARNs, checked by the scripts
verify.mjs                     node infra/verify.mjs — offline checks, no AWS
```

Every script in `aws/`, live or not, prints a plan, refuses on the wrong account, demands a
typed confirmation, and prints its own teardown. All of them take `--dry-run`.

The Lambda has no dependencies and no `package.json`: four `.mjs` files zipped flat. If you
add one, you have added a supply chain to the one process that can sign a shell URL.

Run `node infra/verify.mjs` after any change to `lambda/` or `src/shell-client.mjs`.
