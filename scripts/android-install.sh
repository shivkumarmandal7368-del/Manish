#!/usr/bin/env bash
# One-time Android SDK + Play Store AVD setup for Replit/Linux.
#
# Usage:
#   bash scripts/android-install.sh
#
# Downloads ~3GB (cmdline-tools, emulator, Play Store system image).
# Safe to re-run — skips already-installed components.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=../artifacts/android-emulator/env.sh
source "$ROOT/artifacts/android-emulator/env.sh"

CMDLINE_TOOLS_ZIP="commandlinetools-linux-11076708_latest.zip"
CMDLINE_TOOLS_URL="https://dl.google.com/android/repository/${CMDLINE_TOOLS_ZIP}"

log() { echo "[android-install] $*"; }
die() { echo "[android-install] ERROR: $*" >&2; exit 1; }

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "Missing command: $1"
}

check_host() {
  need_cmd curl
  need_cmd unzip
  need_cmd java

  if [[ ! -r /dev/kvm ]]; then
    log "WARN: /dev/kvm not readable — emulator will be very slow (software QEMU)."
  else
    log "KVM available — hardware acceleration enabled."
  fi
}

install_cmdline_tools() {
  local tools_dir="$ANDROID_SDK_ROOT/cmdline-tools/latest"
  if [[ -x "$tools_dir/bin/sdkmanager" ]]; then
    log "cmdline-tools already installed."
    return 0
  fi

  log "Installing Android cmdline-tools..."
  mkdir -p "$ANDROID_SDK_ROOT/cmdline-tools"
  local tmp_zip
  tmp_zip="$(mktemp /tmp/cmdline-tools.XXXXXX.zip)"
  curl -fsSL "$CMDLINE_TOOLS_URL" -o "$tmp_zip"
  local tmp_dir
  tmp_dir="$(mktemp -d /tmp/cmdline-tools.XXXXXX)"
  unzip -q "$tmp_zip" -d "$tmp_dir"
  rm -f "$tmp_zip"
  rm -rf "$tools_dir"
  mkdir -p "$(dirname "$tools_dir")"
  mv "$tmp_dir/cmdline-tools" "$tools_dir"
  rm -rf "$tmp_dir"
  log "cmdline-tools installed at $tools_dir"
}

accept_licenses() {
  log "Accepting SDK licenses..."
  yes | sdkmanager --sdk_root="$ANDROID_SDK_ROOT" --licenses >/dev/null || true
}

install_sdk_packages() {
  log "Installing SDK packages (platform-tools, emulator, Play Store image)..."
  sdkmanager --sdk_root="$ANDROID_SDK_ROOT" \
    "platform-tools" \
    "emulator" \
    "platforms;android-${ANDROID_API_LEVEL}" \
    "$ANDROID_SYSTEM_IMAGE"
}

create_avd() {
  local avd_dir="$HOME/.android/avd/${ANDROID_AVD_NAME}.avd"
  if [[ -d "$avd_dir" ]]; then
    log "AVD '$ANDROID_AVD_NAME' already exists."
    return 0
  fi

  log "Creating AVD '$ANDROID_AVD_NAME' ($ANDROID_DEVICE_PROFILE, Play Store image)..."
  echo "no" | avdmanager create avd \
    --name "$ANDROID_AVD_NAME" \
    --package "$ANDROID_SYSTEM_IMAGE" \
    --device "$ANDROID_DEVICE_PROFILE" \
    --force
}

write_avd_tweaks() {
  local avd_ini="$HOME/.android/avd/${ANDROID_AVD_NAME}.avd/config.ini"
  [[ -f "$avd_ini" ]] || return 0

  log "Applying AVD performance tweaks..."
  # Remove duplicate/conflicting keys from prior runs, then set clean values.
  sed -i \
    -e '/^hw\.keyboard=/d' \
    -e '/^hw\.ramSize=/d' \
    -e '/^vm\.heapSize=/d' \
    -e '/^disk\.dataPartition\.size=/d' \
    -e '/^fastboot\.forceColdBoot=/d' \
    -e '/^showDeviceFrame=/d' \
    -e '/^PlayStore\.enabled=/d' \
    "$avd_ini"
  {
    echo "PlayStore.enabled=yes"
    echo "hw.keyboard=yes"
    echo "hw.ramSize=3072"
    echo "vm.heapSize=512"
    echo "disk.dataPartition.size=8G"
    echo "fastboot.forceColdBoot=yes"
    echo "showDeviceFrame=no"
  } >> "$avd_ini"
}

fix_kvm_permissions() {
  if [[ -r /dev/kvm ]]; then
    return 0
  fi
  if [[ -w /dev/kvm ]] || sudo chmod 666 /dev/kvm 2>/dev/null; then
    log "KVM permissions fixed (/dev/kvm)."
  else
    log "WARN: Could not fix KVM — emulator may fail to start."
  fi
}

verify_install() {
  log "Verifying install..."
  command -v sdkmanager >/dev/null || die "sdkmanager not on PATH"
  command -v emulator >/dev/null || die "emulator not on PATH"
  command -v adb >/dev/null || die "adb not on PATH"
  emulator -version | head -1
  avdmanager list avd | grep -q "$ANDROID_AVD_NAME" || die "AVD not found after create"
  log "Install complete."
  log "Next: bash scripts/android-start.sh"
}

main() {
  check_host
  fix_kvm_permissions
  mkdir -p "$ANDROID_SDK_ROOT"
  install_cmdline_tools
  accept_licenses
  install_sdk_packages
  create_avd
  write_avd_tweaks
  verify_install
}

main "$@"
