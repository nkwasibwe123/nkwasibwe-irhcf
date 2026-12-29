# Android local AI (Termux + llama.cpp)

This is an **optional, user-run, zero-service-fee** local inference path for Nkwasibwe IRHCF. It does not install anything on the phone automatically and does not change Render production settings.

## What it provides

- A local llama.cpp OpenAI-compatible chat server on the Android phone.
- The Qwen3-0.6B GGUF Q4_0 model (about 429 MB; Apache-2.0 model card).
- Loopback-only binding at `127.0.0.1:8080`; it is not exposed to the LAN or public internet.
- A small context window and one parallel slot to reduce memory pressure on phones.

## Requirements and cautions

- Android with Termux from the official Termux GitHub releases or F-Droid. Do not mix Termux/add-on builds from different sources.
- ARM64 device (`aarch64`).
- At least 3 GiB free internal storage before setup. More free space is safer because compiling llama.cpp creates temporary build files.
- Wi-Fi is recommended. The model download is about 429 MB, excluding source packages and build dependencies.
- Build time, RAM use, heat and battery consumption vary by phone. The exact RAM in the user's device has not been verified; this small model is a cautious starting point, not a performance guarantee. Stop if Android reports low memory or the phone overheats.
- The script asks for the literal word `YES` before installing packages, compiling source, or downloading the model. It does not run the server automatically.
- No root, Docker, paid API, Render Sandbox, public tunnel, or production credential is needed.

## Install

1. Install Termux from [official Termux releases](https://github.com/termux/termux-app/releases) or [F-Droid](https://f-droid.org/packages/com.termux/). Use only one source for Termux and its add-ons.
2. Open Termux and clone this repository:
   ```sh
   pkg update
   pkg install -y git
   git clone --branch feat/android-local-llm-termux-bootstrap --single-branch https://github.com/nkwasibwe123/nkwasibwe-irhcf.git
   cd nkwasibwe-irhcf
   ```
3. Run the setup script:
   ```sh
   bash scripts/android-local-llm-setup.sh
   ```
4. After it completes, start the local server:
   ```sh
   bash ~/nkwasibwe-local-ai/start-irhcf-local-ai.sh
   ```
5. Keep Termux open while using the model. Android may stop background processes to save battery.

## Verify from a second Termux session

Open another Termux session and run:

```sh
curl --fail http://127.0.0.1:8080/health
curl --fail http://127.0.0.1:8080/v1/models
curl --fail http://127.0.0.1:8080/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"Qwen3-0.6B-Q4_0.gguf","messages":[{"role":"user","content":"Reply with: IRHCF local AI is responding."}],"max_tokens":64}'
```

The model identifier is the one returned by `/v1/models`; if the server reports a different identifier, use that exact value in the chat request.

## Important integration boundary

The backend's current local provider accepts an OpenAI-compatible base URL and model ID, but the backend runs on Render while `127.0.0.1` on the phone means the phone itself. Render cannot reach that address. **Do not set Render's `IRHCF_LOCAL_LLM_BASE_URL` to localhost and do not expose this unauthenticated local server to the public internet.**

A secure phone-to-cloud bridge still needs a reviewed, authenticated outbound-polling design (or another private networking design) and must be tested before connecting the production backend. This PR intentionally does not create a tunnel, expose a port, change Render environment variables, deploy, or enable autonomous builds.

## Troubleshooting

- Check architecture with `uname -m`; expected `aarch64`.
- Check free space with `df -h ~`.
- Check the build output before retrying; do not repeatedly compile if storage is low.
- Stop the server with `Ctrl+C`.
- If the phone heats up or Android kills Termux, stop it and reduce workload; do not assume background uptime.
