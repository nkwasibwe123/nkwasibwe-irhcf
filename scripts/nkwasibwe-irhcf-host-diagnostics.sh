#!/usr/bin/env bash
set -Eeuo pipefail

# Read-only inventory for a self-hosted Nkwasibwe IRHCF host.
# Does not install packages, change settings, contact external APIs, or read secrets.

value_or_unknown() {
  local value="${1:-}"
  if [[ -n "$value" ]]; then printf '%s' "$value"; else printf 'unknown'; fi
}

os_name="unknown"
if [[ -r /etc/os-release ]]; then
  os_name="$(. /etc/os-release && printf '%s %s' "${NAME:-Linux}" "${VERSION_ID:-}")"
else
  os_name="$(uname -s 2>/dev/null || printf 'unknown')"
fi

architecture="$(uname -m 2>/dev/null || printf 'unknown')"
cpu_cores="$(getconf _NPROCESSORS_ONLN 2>/dev/null || nproc 2>/dev/null || printf 'unknown')"
memory_kb="unknown"
if [[ -r /proc/meminfo ]]; then
  memory_kb="$(awk '/^MemTotal:/ {print $2; exit}' /proc/meminfo)"
fi
root_disk_free_kb="$(df -Pk "${IRHCF_ROOT_DIR:-/}" 2>/dev/null | awk 'NR == 2 {print $4; exit}')"
uptime_text="$(uptime -p 2>/dev/null || uptime 2>/dev/null || printf 'unknown')"
node_version="$(node --version 2>/dev/null || printf 'not-installed')"
docker_version="$(docker --version 2>/dev/null || printf 'not-installed')"
compose_version="$(docker compose version --short 2>/dev/null || printf 'not-installed')"
systemd_status="not-detected"
command -v systemctl >/dev/null 2>&1 && systemd_status="available"

gpu_status="not-detected"
if command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi -L >/dev/null 2>&1; then
  gpu_status="nvidia-detected"
elif command -v rocm-smi >/dev/null 2>&1 && rocm-smi >/dev/null 2>&1; then
  gpu_status="amd-rocm-detected"
fi

cat <<REPORT
Nkwasibwe IRHCF — Read-only host diagnostics
============================================
OS: $(value_or_unknown "$os_name")
Architecture: $(value_or_unknown "$architecture")
CPU logical cores: $(value_or_unknown "$cpu_cores")
RAM total (KiB): $(value_or_unknown "$memory_kb")
Root filesystem free (KiB): $(value_or_unknown "$root_disk_free_kb")
Uptime: $(value_or_unknown "$uptime_text")
Node.js: $(value_or_unknown "$node_version")
Docker: $(value_or_unknown "$docker_version")
Docker Compose: $(value_or_unknown "$compose_version")
systemd: $systemd_status
GPU: $gpu_status

This report is read-only. It does not verify model quality, sustained throughput,
backup integrity, internet availability, UPS capacity, or high availability.
Do not paste secrets or private environment files into diagnostic reports.
REPORT
