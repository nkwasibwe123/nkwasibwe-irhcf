#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

APP_DIR="${HOME}/nkwasibwe-local-ai"
LLAMA_DIR="${APP_DIR}/llama.cpp"
MODEL_DIR="${APP_DIR}/models"
MODEL_FILE="${MODEL_DIR}/Qwen3-0.6B-Q4_0.gguf"
MODEL_URL="https://huggingface.co/ggml-org/Qwen3-0.6B-GGUF/resolve/main/Qwen3-0.6B-Q4_0.gguf"
MIN_FREE_KB=3145728

fail() { printf '\n[IRHCF] ERROR: %s\n' "$*" >&2; exit 1; }
command -v pkg >/dev/null 2>&1 || fail "Iyi script igenewe Termux kuri Android gusa."
[ "$(uname -m)" = "aarch64" ] || fail "Iyi build script ishyigikira ARM64/aarch64 gusa. Igikoresho cyawe: $(uname -m)."
command -v cmake >/dev/null 2>&1 || true

free_kb="$(df -Pk "$HOME" | awk 'NR==2 {print $4}')"
[ -n "$free_kb" ] && [ "$free_kb" -ge "$MIN_FREE_KB" ] || fail "Hasabwa nibura 3 GiB z'ububiko busigaye mbere yo kubaka no gukurura model. Hasigaye hafi $((${free_kb:-0}/1024)) MiB."
printf '[IRHCF] Iyi setup izakoresha internet, battery na storage. Model ni hafi 429 MB; build ya llama.cpp ikenera umwanya wiyongera.\n'
printf '[IRHCF] Nta mafaranga yishyurwa n’iyi script; data ya internet ishobora kugabanywa na operator wawe.\n'
printf 'Komeza? Andika YES: '
read -r answer
[ "$answer" = "YES" ] || { printf 'Byahagaritswe nta mpinduka zakozwe.\n'; exit 0; }

pkg update
pkg install -y git cmake clang make curl

mkdir -p "$APP_DIR" "$MODEL_DIR"
if [ ! -d "$LLAMA_DIR/.git" ]; then
  git clone --depth 1 https://github.com/ggml-org/llama.cpp.git "$LLAMA_DIR"
else
  git -C "$LLAMA_DIR" pull --ff-only
fi

cmake -S "$LLAMA_DIR" -B "$LLAMA_DIR/build" \
  -DCMAKE_BUILD_TYPE=Release \
  -DGGML_OPENMP=OFF \
  -DLLAMA_BUILD_SERVER=ON \
  -DLLAMA_BUILD_TESTS=OFF \
  -DLLAMA_BUILD_EXAMPLES=ON
cmake --build "$LLAMA_DIR/build" --config Release -j 1 --target llama-server

if [ ! -s "$MODEL_FILE" ]; then
  curl --fail --location --retry 3 --output "$MODEL_FILE.part" "$MODEL_URL"
  mv "$MODEL_FILE.part" "$MODEL_FILE"
fi

[ -x "$LLAMA_DIR/build/bin/llama-server" ] || fail "llama-server ntiyabonetse nyuma ya build."
[ -s "$MODEL_FILE" ] || fail "Model ntiyabitswe neza."
cp "$PWD/scripts/start-irhcf-local-ai.sh" "$APP_DIR/start-irhcf-local-ai.sh"
chmod 700 "$APP_DIR/start-irhcf-local-ai.sh"
printf '\n[IRHCF] Setup yarangiye. Nta server yatangijwe mu buryo bwikora.\n'
printf 'Tangira server ukoresheje:\n'
printf '  bash "%s"\n' "$APP_DIR/start-irhcf-local-ai.sh"
printf '\nModel: %s\n' "$MODEL_FILE"
