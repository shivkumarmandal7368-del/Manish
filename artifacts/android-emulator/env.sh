# Shared Android emulator environment (source from scripts).
# Usage: source "$(dirname "$0")/../artifacts/android-emulator/env.sh"

ANDROID_SDK_ROOT="${ANDROID_SDK_ROOT:-$HOME/.android-sdk}"
ANDROID_HOME="${ANDROID_HOME:-$ANDROID_SDK_ROOT}"
export ANDROID_SDK_ROOT ANDROID_HOME

ANDROID_AVD_NAME="${ANDROID_AVD_NAME:-vanguard_pixel}"
ANDROID_API_LEVEL="${ANDROID_API_LEVEL:-34}"
ANDROID_SYSTEM_IMAGE="system-images;android-${ANDROID_API_LEVEL};google_apis_playstore;x86_64"
ANDROID_DEVICE_PROFILE="${ANDROID_DEVICE_PROFILE:-pixel_6}"

ANDROID_EMULATOR_DISPLAY="${ANDROID_EMULATOR_DISPLAY:-:99}"
ANDROID_EMULATOR_PORT="${ANDROID_EMULATOR_PORT:-5554}"

PATH="$ANDROID_SDK_ROOT/cmdline-tools/latest/bin:$ANDROID_SDK_ROOT/platform-tools:$ANDROID_SDK_ROOT/emulator:$PATH"
export PATH
