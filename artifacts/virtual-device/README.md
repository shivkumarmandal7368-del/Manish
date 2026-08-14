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

## VPS FAST mode (VMOS jaisa tap) — scripts missing fix

Agar `No such file or directory` aaye to Termux se **ye ek line** chalao:

```bash
curl -fsSL "https://raw.githubusercontent.com/shivkumarmandal7368-del/Manish/main/artifacts/virtual-device/scripts/vps-quick-setup.sh" | bash
```

Ye scripts download karke **emulator-agent** (port 9091) start karega. UI mein **FAST ✓** dikhega.

## VPS setup (phone se SSH)

```bash
cd artifacts/virtual-device/scripts
sudo bash vps-bootstrap.sh
bash android-install.sh --full
bash android-start.sh
bash android-status.sh   # Play Store + GMS OK
bash adb-server-start.sh # ADB remote (port 5037)
bash proxy-agent-start.sh # Per-account proxy (port 9090)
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
- **Residential proxy required** — Browser Check wala same proxy (har account alag sticky IP)
- VPS pe `proxy-agent-start.sh` chalao (port 9090)
- API server jahan `adb` available ho — Replit API VPS ko `adb -H IP -P 5037` se connect kare

## VPS proxy-agent update (agar HTTP 404 aaye)

Purana gost download link 404 deta tha. VPS pe naya `proxy-agent.py` copy karo aur restart:

```bash
# JuiceSSH se VPS
pkill -f proxy-agent.py || true
# SFTP se artifacts/virtual-device/scripts/proxy-agent.py → /root/virtual-device/scripts/
bash /root/virtual-device/scripts/proxy-agent-start.sh
curl http://127.0.0.1:9090/health
```

Phir Replit se dubara START SIGNUP dabao.


Cloudzy Nested VPS (4GB+), Oracle Free ARM (alag setup), LuxVPS ~€10
