#!/data/data/com.termux/files/usr/bin/bash
set -eu
export HOME="/data/data/com.termux/files/home"
export PREFIX="/data/data/com.termux/files/usr"
export PATH="$PREFIX/bin:$PATH"
CONFIG="$HOME/.config/nkwasibwe"
LOG="$HOME/.local/share/nkwasibwe"
mkdir -p "$CONFIG" "$LOG" "$HOME/.termux/boot"
# Keep Android from suspending the CPU while the worker is expected to run.
if command -v termux-wake-lock >/dev/null 2>&1; then termux-wake-lock || true; fi
MODEL="$HOME/models/Qwen3-0.6B-Q4_0.gguf"
SERVER="$HOME/llama.cpp/build/bin/llama-server"
if [ -x "$SERVER" ] && [ -f "$MODEL" ] && [ -f "$CONFIG/local-ai.key" ]; then
  if ! pgrep -f "$SERVER.*Qwen3-0.6B-Q4_0.gguf" >/dev/null 2>&1; then
    nohup "$SERVER" -m "$MODEL" --host 127.0.0.1 --port 8080 -c 1024 -t 2 --alias nkwasibwe-local --api-key-file "$CONFIG/local-ai.key" >>"$LOG/local-ai.log" 2>&1 </dev/null &
  fi
fi
# Wait briefly for the local model endpoint, without blocking Android boot indefinitely.
for _ in $(seq 1 60); do
  if curl -fsS --max-time 2 http://127.0.0.1:8080/health >/dev/null 2>&1; then break; fi
  sleep 2
done
if [ -f "$CONFIG/worker-api-base-url" ] && [ -s "$CONFIG/phone-worker.token" ]; then
  nohup node "$HOME/nkwasibwe-irhcf/backend/scripts/android-local-worker.mjs" >>"$LOG/phone-worker.log" 2>&1 </dev/null &
fi
