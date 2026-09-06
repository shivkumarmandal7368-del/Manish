#!/usr/bin/env bash
# VPS bootstrap — Ubuntu/Debian pe system dependencies.
# Usage: sudo bash scripts/vps-bootstrap.sh

set -euo pipefail

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq \
  openjdk-21-jre-headless \
  unzip curl ca-certificates \
  qemu-kvm libvirt-daemon-system \
  xvfb libgl1 libx11-6 libxkbcommon0 libpulse0

if [[ -e /dev/kvm ]]; then
  chmod 666 /dev/kvm 2>/dev/null || true
  echo "OK: /dev/kvm available"
else
  echo "WARN: /dev/kvm missing — nested KVM VPS chahiye (Cloudzy, Oracle, etc.)"
fi

java -version | head -1
echo "Bootstrap done. Next: bash scripts/android-install.sh --full"
