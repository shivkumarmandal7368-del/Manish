#!/usr/bin/env bash
# Android SDK + Play Store AVD install for KVM VPS.
#
# Usage:
#   bash scripts/android-install.sh --full    # recommended on VPS
#   bash scripts/android-install.sh --lite    # adb only

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=../config/env.sh
source "$ROOT/config/env.sh"

CMDLINE_TOOLS_ZIP="commandlinetools-linux-11076708_latest.zip"
CMDLINE_TOOLS_URL="https://dl.google.com/android/repository/${CMDLINE_TOOLS_ZIP}"

INSTALL_MODE="full"

log() { echo "[android-install] $*"; }
die() { echo "[android-install] ERROR: $*" >&2; exit 1; }

parse_args() {
  for arg in "$@"; do
    case "$arg" in
      --lite) INSTALL_MODE="lite" ;;
      --full) INSTALL_MODE="full" ;;
      -h|--help)
        sed -n '2,7p' "$0"
        exit 0
        ;;
    esac
  done
}

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "Missing: $1 — run: sudo bash scripts/vps-bootstrap.sh"
}

check_kvm() {
  if [[ "$INSTALL_MODE" == "lite" ]]; then return 0; fi
  [[ -e /dev/kvm ]] || die "No /dev/kvm — use nested-KVM VPS (Cloudzy, Oracle, etc.)"
  [[ -r /dev/kvm ]] || chmod 666 /dev/kvm 2>/dev/null || die "/dev/kvm not readable"
  log "KVM OK"
}

check_disk_space() {
  local need_mb=6000
  [[ "$INSTALL_MODE" == "lite" ]] && need_mb=800
  local avail_mb
  avail_mb="$(df -Pm "$HOME" | awk 'NR==2 {print $4}')"
  log "Disk free: ${avail_mb}MB (need ~${need_mb}MB)"
  [[ "$avail_mb" -ge "$need_mb" ]] || die "Disk space kam hai"
}

pkg_installed() {
  sdkmanager --sdk_root="$ANDROID_SDK_ROOT" --list_installed 2>/dev/null | grep -Fq "$1"
}

install_one_package() {
  local pkg="$1"
  pkg_installed "$pkg" && { log "Skip (installed): $pkg"; return 0; }
  local n
  for n in 1 2 3; do
    log "Installing ($n/3): $pkg"
    rm -rf "$ANDROID_SDK_ROOT/.temp" 2>/dev/null || true
    sdkmanager --sdk_root="$ANDROID_SDK_ROOT" "$pkg" && { log "OK: $pkg"; return 0; }
    sleep 5
  done
  die "Failed: $pkg"
}

install_cmdline_tools() {
  local tools_dir="$ANDROID_SDK_ROOT/cmdline-tools/latest"
  [[ -x "$tools_dir/bin/sdkmanager" ]] && return 0
  log "Downloading cmdline-tools..."
  mkdir -p "$ANDROID_SDK_ROOT/cmdline-tools"
  local zip tmp
  zip="$(mktemp /tmp/cmdline.XXXXXX.zip)"
  tmp="$(mktemp -d)"
  curl -fsSL "$CMDLINE_TOOLS_URL" -o "$zip"
  unzip -q "$zip" -d "$tmp"
  rm -f "$zip"
  rm -rf "$tools_dir"
  mv "$tmp/cmdline-tools" "$tools_dir"
  rm -rf "$tmp"
}

install_sdk_packages() {
  export JAVA_TOOL_OPTIONS="${JAVA_TOOL_OPTIONS:-} -Xmx1024m"
  install_one_package "platform-tools"
  [[ "$INSTALL_MODE" == "lite" ]] && return 0
  install_one_package "platforms;android-${ANDROID_API_LEVEL}"
  install_one_package "emulator"
  install_one_package "$ANDROID_SYSTEM_IMAGE"
}

create_avd() {
  [[ "$INSTALL_MODE" == "lite" ]] && return 0
  local avd_dir="$HOME/.android/avd/${ANDROID_AVD_NAME}.avd"
  [[ -d "$avd_dir" ]] && { log "AVD exists: $ANDROID_AVD_NAME"; return 0; }
  log "Creating AVD $ANDROID_AVD_NAME..."
  echo no | avdmanager create avd -n "$ANDROID_AVD_NAME" -k "$ANDROID_SYSTEM_IMAGE" -d "$ANDROID_DEVICE_PROFILE" --force
  local ini="$avd_dir/config.ini"
  [[ -f "$ini" ]] || return 0
  {
    echo "PlayStore.enabled=yes"
    echo "hw.keyboard=yes"
    echo "hw.ramSize=3072"
    echo "vm.heapSize=512"
    echo "disk.dataPartition.size=8G"
    echo "fastboot.forceColdBoot=yes"
    echo "showDeviceFrame=no"
  } >> "$ini"
}

verify_install() {
  adb version | head -1
  if [[ "$INSTALL_MODE" == "lite" ]]; then
    log "Lite install done."
    return 0
  fi
  emulator -version | head -1
  avdmanager list avd | grep -q "$ANDROID_AVD_NAME"
  log "Full install done. Next: bash scripts/android-start.sh"
}

main() {
  parse_args "$@"
  need_cmd curl
  need_cmd unzip
  need_cmd java
  check_kvm
  check_disk_space
  mkdir -p "$ANDROID_SDK_ROOT" "$ANDROID_SDK_HOME" "$ANDROID_AVD_HOME"
  install_cmdline_tools
  yes | sdkmanager --sdk_root="$ANDROID_SDK_ROOT" --licenses >/dev/null || true
  install_sdk_packages
  create_avd
  verify_install
}

main "$@"
