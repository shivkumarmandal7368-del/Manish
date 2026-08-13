# Vanguard Android VPS

KVM VPS pe Android emulator + Google Play Store setup.

**Alag project** — Vanguard MX (Replit/Telegram) se independent.

## VPS requirements

| Spec | Minimum |
|------|---------|
| Nested KVM (`/dev/kvm`) | Required |
| RAM | 8 GB |
| Disk | 40 GB SSD |
| OS | Ubuntu 22.04 / Debian 12 |

Recommended providers: Cloudzy Nested VPS, Oracle Cloud Free (ARM = different setup), LuxVPS.

## Quick start (phone se SSH bhi chalega)

```bash
git clone https://github.com/shivkumarmandal7368-del/vanguard-android-vps.git
cd vanguard-android-vps

# 1) System deps (pehli baar)
sudo bash scripts/vps-bootstrap.sh

# 2) Android SDK + Play Store image (~3GB, 15-30 min)
bash scripts/android-install.sh --full

# 3) Start emulator
bash scripts/android-start.sh

# 4) Verify Play Store
bash scripts/android-status.sh

# Stop
bash scripts/android-stop.sh
```

## Project structure

```
vanguard-android-vps/
├── config/env.sh           # SDK paths, AVD name
├── scripts/
│   ├── vps-bootstrap.sh    # apt install java/kvm/xvfb
│   ├── android-install.sh
│   ├── android-start.sh
│   ├── android-status.sh
│   └── android-stop.sh
└── README.md
```

## Next phases

- [ ] Appium automation
- [ ] Gmail signup + OTP API
- [ ] Replit/Vanguard MX se connect (optional)

## Related repo

Main app (Telegram, Browser Check): [Manish](https://github.com/shivkumarmandal7368-del/Manish)
