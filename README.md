# SmartDrip

Closed-loop, predictive drip irrigation and fertigation for smallholder greenhouses.
IETP4115 multidisciplinary project, AASTU.

```
smartdrip/
├── firmware/     ESP32 code (PlatformIO, Arduino)          owner: ECE (Natnael)
├── backend/      NestJS API, prediction, alerts             owner: Software
├── dashboard/    React web dashboard                        owner: Software
├── simulator/    fake ESP32 for testing without hardware    owner: Software
├── database/     schema.sql (PostgreSQL)
└── docs/API.md   the data format between all parts. Read this first.
```

## How the parts talk

```
 ESP32 ──(WiFi, HTTP JSON every 30 s)──► Backend (NestJS) ──► PostgreSQL
   ▲                                       │  ▲
   └──── polls commands + settings ────────┘  │
                                              │
                       Dashboard (React) ─────┘     Open-Meteo forecast ──► Backend
```

The ESP32 makes all watering decisions itself, so the plants are watered even if WiFi or the backend is down.
The backend stores data, predicts the next watering, raises alerts and passes on dashboard commands.

## Requirements

- Node.js 20 or newer
- PostgreSQL 14 or newer (or Docker, to use `docker-compose.yml`)
- For the firmware: VS Code with the PlatformIO extension

## Run it on your laptop (no hardware needed)

```bash
# 1. Database
docker compose up -d                  # or use your own PostgreSQL

# 2. Backend
cd backend
cp .env.example .env                  # edit DEVICE_KEY, DATABASE_URL if needed
npm install
npm run build && npm start            # or: npm run start:dev  (restarts on changes)
# -> http://localhost:3000/api/health  should show {"ok":true,...}

# 3. Simulator (new terminal): 48 hours of history, then live data every 30 s
cd simulator
node simulator.mjs --key <DEVICE_KEY from backend/.env> --backfill 48

# 4. Dashboard (new terminal)
cd dashboard
npm install
npm run dev                           # open http://localhost:5173
```

The database tables are created automatically when the backend starts (from `database/schema.sql`).

## Run it with the real ESP32

1. Laptop and ESP32 on the **same WiFi** (a phone hotspot works well for the demo).
2. Find the laptop's IP address (`ipconfig` on Windows). Allow port 3000 through the firewall.
3. In `firmware/include/`, copy `secrets.example.h` to `secrets.h` and set the WiFi, `SERVER_URL`
   (`http://<laptop-ip>:3000/api`) and `DEVICE_KEY`.
4. Upload the firmware (see `firmware/README.md`). Stop the simulator: only one device should send data.

## Tests

```bash
cd backend && npm test                                   # prediction maths
cd firmware && g++ -std=c++17 -I src test/test_controller.cpp src/controller.cpp -o test/build/test && ./test/build/test
```

The firmware tests run the real control logic on a laptop: watering stops when wet, maximum run time and
cooldown, tank low, fertigation → rinse → diversion, stop button, sensor fault, `millis()` overflow and the
hard pump limit.

## Who sets what (Settings page)

| Setting | Who measures it |
|---|---|
| Sensor raw values in dry and saturated soil | ECE (calibration) |
| Pump A and B flow (mL/s) | Mechanical (measuring cylinder, 30 s, 3 times) |
| Fertigation time, diversion time, salt limit | Chemical |
| Roof area | Civil / Environmental |
| Dry and wet thresholds | The group |

## Demo tips

- Have the simulator ready as a backup in case the WiFi or the hardware fails on the day.
- `POST /api/predictions/run` (the "Update now" link) refreshes the prediction immediately.
- The dashboard works on a phone on the same WiFi: `http://<laptop-ip>:5173`.
