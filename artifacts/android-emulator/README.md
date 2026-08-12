# Android Emulator (Play Store)

Replit pe real Android emulator with Google Play Store — Gmail signup ke liye base layer.

## Quick start

```bash
# 1) One-time install (~3GB download, 10–20 min)
bash scripts/android-install.sh

# 2) Start emulator (background)
bash scripts/android-start.sh

# 3) Verify Play Store + GMS
bash scripts/android-status.sh

# Stop
bash scripts/android-stop.sh
```

## Kya install hota hai

| Component | Detail |
|-----------|--------|
| SDK root | `~/.android-sdk` |
| AVD name | `vanguard_pixel` |
| Device | Pixel 6 profile |
| System image | Android 34, `google_apis_playstore`, x86_64 |
| Display | Xvfb `:99` (headless) |

Play Store image confirm: `advancedFeatures.ini` mein `PlayStoreImage = on`.

## Requirements

- KVM (`/dev/kvm`) — readable hona chahiye (`scripts/android-start.sh` auto-fix try karta hai)
- ~3GB RAM emulator ke liye (host pe 8GB+ recommended)
- ~8GB disk SDK + AVD ke liye
- Pehli cold boot 5–15 min lag sakti hai

## Troubleshooting

### KVM permission error

```bash
sudo chmod 666 /dev/kvm
```

Phir dubara `bash scripts/android-start.sh`.

### Emulator offline / boot slow

- Pehli baar cold boot slow hoti hai — 15 min wait karo
- `bash scripts/android-stop.sh` → phir `bash scripts/android-start.sh`
- Logs: `.android-runtime/emulator.log`

### Nested virtualization (cloud VMs)

Kuch cloud/container VMs mein KVM device dikhta hai lekin Android guest kernel boot complete nahi hota (adb `offline` rehta hai). Agar aisa ho:

1. Host pe proper nested KVM enable karo, ya
2. Dedicated Replit/machine use karo jahan `/dev/kvm` fully kaam kare

Scripts sahi hain — issue usually host virtualization ki limitation hoti hai.

## Useful adb commands

```bash
source artifacts/android-emulator/env.sh
adb -s emulator-5554 shell pm list packages | grep vending   # Play Store
adb -s emulator-5554 shell am start -a android.intent.action.VIEW -d market://details?id=com.google.android.gm
```

## Next phases (not built yet)

1. Appium + UI automation
2. Virtual Device tab in gmail-checker
3. Manual OTP input during Gmail signup
