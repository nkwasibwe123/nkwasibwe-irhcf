# Android local AI worker setup

This is a zero-cost, opt-in bridge between the Nkwasibwe backend and the local llama.cpp server on an Android phone. The phone makes outbound HTTPS requests; it does not expose port 8080 to the internet and does not need a Cloudflare tunnel.

## Before installation

1. Merge and deploy the worker API changes to the backend. Until then, the routes do not exist on production.
2. Confirm the phone has the local model at `~/models/Qwen3-0.6B-Q4_0.gguf`, llama.cpp at `~/llama.cpp/build/bin/llama-server`, and the private local key at `~/.config/nkwasibwe/local-ai.key`.
3. Install the Termux:Boot Android companion app and Termux:API from the same trusted F-Droid source as Termux. Open Termux:Boot once after installing it.
4. In Android App Info for Termux and Termux:Boot, allow background activity and set battery use to Unrestricted if the device offers that setting.

## Register and install

1. Sign in to Nkwasibwe IRHCF.
2. Open Dashboard → Settings → Advanced → Android local AI background worker.
3. Select **Register this phone**. Copy the token displayed once. It is a secret; do not share it. Use **Check phone connection** later to see whether a recent heartbeat reached the backend.
4. In Termux, install the small runtime dependencies if needed:
   ```sh
   pkg install nodejs curl termux-api
   ```
5. Download and inspect the installer, then run it:
   ```sh
   curl -fsSL https://raw.githubusercontent.com/nkwasibwe123/nkwasibwe-irhcf/main/backend/scripts/install-android-local-worker.sh -o ~/install-nkwasibwe-worker.sh
   less ~/install-nkwasibwe-worker.sh
   bash ~/install-nkwasibwe-worker.sh
   ```
6. Enter the backend URL (default: `https://nkwasibwe-irhcf.onrender.com`) and paste the one-time worker token when prompted.

The installer stores the token with owner-only file permissions, downloads the worker script, installs a Termux:Boot launcher and starts the background supervisor. It does not print the token to logs.

## Connect the worker to Software Factory lifecycle

After the backend changes are merged and deployed, an administrator may set the backend environment variable `IRHCF_PHONE_LOCAL_AI_ENABLED=true` and restart the backend. This is an explicit opt-in: without it, lifecycle AI requests do not enter the phone queue. The authenticated lifecycle request owner is carried into the queue row; a phone worker can only claim and complete tasks belonging to its registered account.

The lifecycle bridge waits up to five minutes for a result. If the phone is offline, the task remains queued and the lifecycle request times out visibly; the bridge does not silently switch to a paid provider. A timed-out task may still be picked up later, so check task status before resubmitting.

The current phone model is Qwen3-0.6B with a 1024-token context in the verified setup. It is suitable for basic text experiments, not reliable multi-file software generation or deep security review. Larger prompts can exceed its context and generated JSON/code may be incomplete. Passing this bridge test does not prove full Software Factory capability. A free isolated sandbox and stronger local inference capacity must be independently verified before autonomous build workers can run; the existing billable-sandbox approval gate must not be bypassed.

## What happens after setup

- The supervisor starts llama.cpp bound only to `127.0.0.1:8080` and starts the phone worker.
- The worker polls the authenticated backend queue, executes only explicitly delegated text tasks with the local model, and reports progress/results.
- If the network is unavailable, it backs off and retries automatically. The task remains durable on the backend; expired leases are returned to the phone queue or failed after the retry budget is exhausted.
- If the worker or model process exits, the supervisor attempts to restart it.
- Termux:Boot starts the supervisor after an Android reboot. No Termux terminal page needs to remain open.

## Logs and limitations

Logs are written under `~/.local/share/nkwasibwe/`:
- `supervisor.log`
- `local-ai.log`
- `phone-worker.log`

Android can still force-stop background apps, especially under aggressive battery management. Termux:Boot, Termux:API wake lock and Unrestricted battery settings reduce this risk but cannot guarantee 24/7 uptime. The phone must be powered, connected to the internet and not force-stopped. The local Qwen3-0.6B model is small; this worker currently performs text-task inference only. It does not yet build or deploy software artifacts by itself.
