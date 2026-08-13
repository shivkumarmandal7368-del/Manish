#!/usr/bin/env bash
# Android SDK + Play Store AVD install for KVM VPS.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
source "$(dirname "$0")/env.sh"

CMDLINE_TOOLS_ZIP="commandlinetools-linux-11076708_latest.zip"
CMDLINE_TOOLS_URL="https://dl.google.com/android/repository/${CMDLINE_TOOLS_ZIP}"
ANDROID_DEVICE_PROFILE="${ANDROID_DEVICE_PROFILE:-pixel_6}"
ANDROID_AVD_HOME="${ANDROID_AVD_HOME:-$HOME/.android/avd}"
INSTALL_MODE="full"

log() { echo "[android-install] $*"; }
die() { echo "[android-install] ERROR: $*" >&2; exit 1; }

for arg in "$@"; do
  case "$arg" in --lite) INSTALL_MODE="lite" ;; --full) INSTALL_MODE="full" ;; esac
done

need_cmd() { command -v "$1" >/dev/null 2>&1 || die "Missing: $1 — sudo bash vps-bootstrap.sh"; }

check_kvm() {
  [[ "$INSTALL_MODE" == "lite" ]] && return 0
  [[ -e /dev/kvm ]] || die "No /dev/kvm"
  [[ -r /dev/kvm ]] || chmod 666 /dev/kvm 2>/dev/null || true
}

pkg_installed() { sdkmanager --sdk_root="$ANDROID_SDK_ROOT" --list_installed 2>/dev/null | grep -Fq "$1"; }

install_one_package() {
  local pkg="$1"
  pkg_installed "$pkg" && { log "Skip: $pkg"; return 0; }
  for n in 1 2 3; do
    log "Install ($n/3): $pkg"
    sdkmanager --sdk_root="$ANDROID_SDK_ROOT" "$pkg" && return 0
    sleep 5
  done
  die "Failed: $pkg"
}

install_cmdline_tools() {
  local tools_dir="$ANDROID_SDK_ROOT/cmdline-tools/latest"
  [[ -x "$tools_dir/bin/sdkmanager" ]] && return 0
  mkdir -p "$ANDROID_SDK_ROOT/cmdline-tools"
  local zip tmp; zip="$(mktemp /tmp/cmdline.XXXXXX.zip)"; tmp="$(mktemp -d)"
  curl -fsSL "$CMDLINE_TOOLS_URL" -o "$zip"
  unzip -q "$zip" -d "$tmp"; rm -f "$zip"
  rm -rf "$tools_dir"; mv "$tmp/cmdline-tools" "$tools_dir"; rm -rf "$tmp"
}

create_avd() {
  [[ "$INSTALL_MODE" == "lite" ]] && return 0
  local avd_dir="$ANDROID_AVD_HOME/${ANDROID_AVD_NAME}.avd"
  if [[ -d "$avd_dir" ]]; then
    log "AVD exists: $avd_dir"
    return 0
  fi
  echo no | avdmanager create avd -n "$ANDROID_AVD_NAME" -k "$ANDROID_SYSTEM_IMAGE" -d "$ANDROID_DEVICE_PROFILE" --force
  [[ -f "$avd_dir/config.ini" ]] || die "AVD not created at $avd_dir"
  { echo PlayStore.enabled=yes; echo hw.ramSize=3072; } >> "$avd_dir/config.ini"
}

need_cmd curl; need_cmd unzip; need_cmd java
check_kvm
mkdir -p "$ANDROID_SDK_ROOT"
install_cmdline_tools
yes | sdkmanager --sdk_root="$ANDROID_SDK_ROOT" --licenses >/dev/null || true
export JAVA_TOOL_OPTIONS="${JAVA_TOOL_OPTIONS:-} -Xmx1024m"
install_one_package "platform-tools"
if [[ "$INSTALL_MODE" == "full" ]]; then
  install_one_package "platforms;android-${ANDROID_API_LEVEL}"
  install_one_package "emulator"
  install_one_package "$ANDROID_SYSTEM_IMAGE"
  create_avd
fi
log "Done. bash android-start.sh"
