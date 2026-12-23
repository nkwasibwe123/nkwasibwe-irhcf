#!/data/data/com.termux/files/usr/bin/bash
set -eu
CONFIG="$HOME/.config/nkwasibwe"
BOOT="$HOME/.termux/boot"
LOG="$HOME/.local/share/nkwasibwe"
BRANCH="feat/zero-cost-phone-local-ai-bridge"
RAW="https://raw.githubusercontent.com/nkwasibwe123/nkwasibwe-irhcf/$BRANCH/backend/scripts"
mkdir -p "$CONFIG" "$BOOT" "$LOG"
command -v curl >/dev/null 2>&1 || { echo "Install curl first: pkg install curl"; exit 1; }
command -v node >/dev/null 2>&1 || { echo "Install Node.js first: pkg install nodejs"; exit 1; }
printf "Nkwasibwe backend URL [https://nkwasibwe-irhcf.onrender.com]: "
read -r API_URL
API_URL="${API_URL:-https://nkwasibwe-irhcf.onrender.com}"
case "$API_URL" in https://*) ;; *) echo "HTTPS URL required."; exit 1;; esac
printf "Paste the one-time phone worker token (input hidden): "
stty -echo
read -r WORKER_TOKEN
stty echo
printf "\n"
case "$WORKER_TOKEN" in irhcf_phone_v1_*) ;; *) echo "Token format is invalid."; exit 1;; esac
printf "%s" "$API_URL" > "$CONFIG/worker-api-base-url"
printf "%s" "$WORKER_TOKEN" > "$CONFIG/phone-worker.token"
chmod 600 "$CONFIG/worker-api-base-url" "$CONFIG/phone-worker.token"
curl -fsSL "$RAW/android-local-worker.mjs" -o "$CONFIG/android-local-worker.mjs"
curl -fsSL "$RAW/android-local-worker-boot.sh" -o "$BOOT/00-nkwasibwe-irhcf.sh"
chmod 700 "$CONFIG/android-local-worker.mjs" "$BOOT/00-nkwasibwe-irhcf.sh"
echo "Installed boot launcher and background worker."
echo "Install the separate Termux:Boot Android app from the same trusted F-Droid source, then open it once."
echo "Allow Termux background/battery use in Android settings."
echo "Starting now..."
nohup bash "$BOOT/00-nkwasibwe-irhcf.sh" >>"$LOG/supervisor.log" 2>&1 </dev/null &
echo "Background supervisor started. You can leave Termux now."
