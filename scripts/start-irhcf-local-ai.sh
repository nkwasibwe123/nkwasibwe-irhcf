#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail
APP_DIR="${HOME}/nkwasibwe-local-ai"
LLAMA_SERVER="${APP_DIR}/llama.cpp/build/bin/llama-server"
MODEL_FILE="${APP_DIR}/models/Qwen3-0.6B-Q4_0.gguf"

[ -x "$LLAMA_SERVER" ] || { echo "Banza ukore setup: bash ~/nkwasibwe-irhcf/scripts/android-local-llm-setup.sh"; exit 1; }
[ -s "$MODEL_FILE" ] || { echo "Model ntiyabonetse. Ongera ukore setup."; exit 1; }

echo "IRHCF local model iratangira kuri 127.0.0.1:8080 gusa. Ntugafungure port kuri internet."
exec "$LLAMA_SERVER" \
  --model "$MODEL_FILE" \
  --host 127.0.0.1 \
  --port 8080 \
  --ctx-size 2048 \
  --threads 2 \
  --parallel 1
