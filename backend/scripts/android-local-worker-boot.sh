#!/data/data/com.termux/files/usr/bin/bash
set -eu
export HOME="/data/data/com.termux/files/home"
export PREFIX="/data/data/com.termux/files/usr"
export PATH="$PREFIX/bin:$PATH"
CONFIG="$HOME/.config/nkwasibwe"
LOG="$HOME/.local/share/nkwasibwe"
mkdir -p "$CONFIG" "$LOG"
if command -v termux-wake-lock >/dev/null 2>&1; then termux-wake-lock || true; fi
SERVER="$HOME/llama.cpp/build/bin/llama-server"
MODEL="$HOME/models/Qwen3-0.6B-Q4_0.gguf"
# One supervisor survives worker/model crashes and restarts either process.
while true; do
  if [ -x "$SERVER" ] && [ -f "$MODEL" ] && [ -f "$CONFIG/local-ai.key" ]; then
    if ! pgrep -f "llama-server.*Qwen3-0.6B-Q4_0.gguf" >/dev/null 2>&1; then
      nohup "$SERVER" -m "$MODEL" --host 127.0.0.1 --port 8080 -c 1024 -t 2 --alias nkwasibwe-local --api-key-file "$CONFIG/local-ai.key" >>"$LOG/local-ai.log" 2>&1 </dev/null &
    fi
  fi
  if [ -f "$CONFIG/worker-api-base-url" ] && [ -s "$CONFIG/phone-worker.token" ]; then
    if ! pgrep -f "node .*android-local-worker.mjs" >/dev/null 2>&1; then
      nohup node "$CONFIG/android-local-worker.mjs" >>"$LOG/phone-worker.log" 2>&1 </dev/null &
    fi
  fi
  sleep 30
done
