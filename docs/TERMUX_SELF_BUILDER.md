# Termux local self-builder

This is a local candidate generator for an Android/Termux checkout. It uses only an OpenAI-compatible model listening on loopback, such as the local `llama-server` already used by IRHCF. It is not an always-on agent and it does not claim to run tests or deploy production.

## Prerequisites

- Termux with Node.js 20+ and Git.
- A local model server running on the same Android device at `http://127.0.0.1:8080/v1/chat/completions`.
- A clean Git checkout of `nkwasibwe123/nkwasibwe-irhcf`.
- Optional for publishing: Git remote authentication already configured (for example `gh auth setup-git`) and a GitHub token with only repository Contents and Pull requests permissions.

## Run locally

```sh
pkg install nodejs-lts git
git clone https://github.com/nkwasibwe123/nkwasibwe-irhcf.git
cd nkwasibwe-irhcf
export IRHCF_LOCAL_LLM_URL=http://127.0.0.1:8080/v1/chat/completions
export IRHCF_LOCAL_LLM_MODEL=local-model
node tools/termux-self-builder.js --goal "Add a tested Kinyarwanda language-detection improvement"
```

The tool:
- refuses to run with a dirty working tree;
- blocks non-loopback model endpoints, so project context is not sent to a cloud model;
- sends only a small, redacted selection of tracked source files to the local model;
- accepts at most 8 files / 180 KB, and only under `backend/core/`, `backend/routes/`, `backend/capabilities/`, `backend/agents/` or `docs/`;
- rejects secrets, manifests, server bootstrap files, path traversal and symlink escapes;
- creates a separate local branch and runs only `git diff --check`;
- does not execute model-generated code, merge, deploy, alter credentials or change security policy.

Review the local diff yourself. The CI pipeline on GitHub must run tests and security checks before a candidate is considered. A small local model may produce weak or invalid code; the tool fails closed if the response is not valid JSON.

## Optional draft pull request

Only after reviewing the local diff:

```sh
gh auth setup-git
export IRHCF_GITHUB_REPO=nkwasibwe123/nkwasibwe-irhcf
export GITHUB_TOKEN='[short-lived token with Contents and Pull requests permissions]'
node tools/termux-self-builder.js --goal "Your bounded change" --publish
```

Publishing pushes a branch and opens a draft PR. It never merges or deploys. The Git remote must already have working authentication; the token is used only for the GitHub API request and is not written to Git config.

## Current limitations

- The current Qwen 0.6B local model may not reliably produce repository-quality changes.
- The builder creates candidates; it does not automatically run generated code on the phone.
- The GitHub Actions CI is the verification environment. The candidate must pass the full checks and receive owner review.
- This tool does not turn on the Render self-improvement build worker. The remote isolated sandbox has not been verified as zero-cost, and the AI/API budget remains 0 RWF.


## Enroll this Android device as a private mesh node

After the backend PR is reviewed, merged and deployed, the Android device can register an Ed25519 identity. This currently enrolls the node and grants only `health_read`; it does not yet create a mesh tunnel or allow remote commands.

```sh
export IRHCF_API_BASE_URL=https://nkwasibwe-irhcf.onrender.com
export IRHCF_AUTH_TOKEN='[your IRHCF login token]'
export IRHCF_MESH_NODE_LABEL='My Android Termux node'
node tools/termux-mesh-enroll.js
```

The script:
- requires HTTPS except for loopback testing;
- creates an Ed25519 keypair locally and stores the private key with mode 0600 in `~/.config/nkwasibwe-irhcf/mesh-node/`;
- signs a short-lived, one-time server challenge;
- sends only the public key and proof to IRHCF;
- never stores or prints the IRHCF login token;
- stores node metadata without the private key.

Keep the private key directory backed up securely. If the device is lost, revoke its node under the authenticated IRHCF account. Do not copy the private key into chat or a public repository.


After enrollment, send signed liveness heartbeats:

```sh
node tools/termux-mesh-heartbeat.js --watch
```

The heartbeat is signed by the node's Ed25519 private key, uses a fresh nonce, and is rejected if replayed, stale, expired or revoked. It only updates the node's last-seen time; it does not execute remote commands or route mesh traffic.
