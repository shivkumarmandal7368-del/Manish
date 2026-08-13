# Virtual Device — Gmail Create via VPS Android Emulator

Yeh section **Manish project ka alag module** hai. Telegram→Excel ko touch nahi karta.

## Flow

```
Telegram Bot  →  SYNC (Create Gmail messages)  →  Task queue
                                                      ↓
VPS Emulator (Play Store + GMS)  ←  ADB connect  ←  API
                                                      ↓
UI: Phone number + OTP enter  →  adb input  →  Gmail signup
```

## Telegram bot message format

Bot se aisa message aana chahiye:

```
Create: newuser@gmail.com
Password: MySecretPass123
First: Rahul
Last: Kumar
```

Ya:

```
Create Gmail
Email: newuser@gmail.com
Password: MySecretPass123
Name: Rahul Kumar
```

## VPS setup (phone se SSH)

```bash
cd artifacts/virtual-device/scripts
sudo bash vps-bootstrap.sh
bash android-install.sh --full
bash android-start.sh
bash android-status.sh   # Play Store + GMS OK
```

Emulator ko network pe expose karo (Replit API se connect):

```bash
# VPS pe — adb server sab interfaces pe (port 5037)
bash adb-server-start.sh
```

UI mein **VPS IP** = `151.247.197.242` (default ADB server port **5037**)

## API endpoints

| Method | Path | Kaam |
|--------|------|------|
| GET | `/api/virtual-device/status` | Tasks + emulator status |
| POST | `/api/virtual-device/config` | `{ adbHost: "1.2.3.4:5555" }` |
| POST | `/api/virtual-device/emulator/connect` | adb connect |
| POST | `/api/virtual-device/telegram/sync` | Bot se Create tasks lao |
| POST | `/api/virtual-device/tasks/:id/start` | `{ phone }` — signup open |
| POST | `/api/virtual-device/tasks/:id/otp` | `{ otp }` — OTP type |

## Requirements

- Telegram auth: pehle **TELEGRAM → EXCEL** tab se login (same session reuse)
- VPS: nested KVM, 8GB RAM, Play Store image
- API server jahan `adb` available ho **ya** VPS pe sirf emulator, Replit API VPS ko `adb connect` kare

## VPS providers

Cloudzy Nested VPS (4GB+), Oracle Free ARM (alag setup), LuxVPS ~€10
