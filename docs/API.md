# SmartDrip API and data format

Base URL: `http://<backend-computer-ip>:3000/api`

This is the contract between the firmware (Natnael), the backend and the dashboard (Software).
**Do not change a field name on one side only.** If something must change, update this file, the
firmware (`firmware/src/main.cpp`), the simulator and the backend together.

## Conventions

- Times from the ESP32 are **Unix seconds (UTC)**. The ESP32 syncs its clock with NTP.
- Readings and events are always sent as a **list**, even when there is only one.
- Re-sending the same reading or event is safe: the backend ignores duplicates
  (same device + time for readings, same device + type + start for events).
- Volumes are never measured. The backend calculates `volume_ml = run_s × pump flow`
  using the flow the mechanical team measured (Settings page).

## Device endpoints (ESP32 and simulator)

Every request needs the header `X-Device-Key: <DEVICE_KEY>`. A wrong key returns `401`.

### POST /device/readings

```json
{ "readings": [
  { "t": 1765540800, "raw": 2140, "pct": 41.5, "tank_ok": true },
  { "t": 1765540830, "raw": 2152, "pct": 41.1, "tank_ok": true }
]}
```

| Field | Type | Meaning |
|---|---|---|
| t | int | Unix seconds when the reading was taken |
| raw | int 0–4095 | averaged ADC value |
| pct | number 0–100, optional | moisture %; if missing, the backend calculates it from the calibration |
| tank_ok | bool | float switch in water tank A |

Response: `{ "received": 2, "saved": 2 }`. Up to 500 readings per request.

### POST /device/events

```json
{ "events": [
  { "type": "watering", "start": 1765540900, "end": 1765541320, "pump": "A", "run_s": 40, "trigger": "auto",
    "details": { "pulses": 4, "moisture_before": 33.8, "moisture_after": 61.2, "stop_reason": "wet" } }
]}
```

| type | Sent when | Extra fields |
|---|---|---|
| watering | a watering cycle ends | pump A, run_s, trigger, details: pulses, moisture_before, moisture_after, stop_reason (`wet`, `max_run`, `tank_low`, `sensor_fault`, `stopped`, `safety`) |
| fertigation | Pump B finished | pump B, run_s, trigger |
| rinse | Pump A rinse after fertigation finished | pump A, run_s, trigger |
| diversion | rinse finished; drainage must go to the separate container | end = start + diversion time |
| tank_low / tank_refilled | float switch changed (stable for 5 s) | — |
| sensor_fault | sensor reading out of range | details.raw |
| safety_stop | pumps stopped for safety or by the stop button | details.reason |
| reboot | ESP32 started | details.reason (e.g. `brownout`) |
| wifi_reconnect | WiFi back after at least 60 s | details.offline_s, details.buffered |

### GET /device/commands

Returns pending commands and marks them as sent. Commands older than 10 minutes expire,
so a pump never starts long after someone pressed a button.

```json
{ "commands": [ { "id": 12, "type": "water_now", "payload": null } ] }
```

Types: `water_now`, `start_fertigation`, `stop_all`, `reload_settings`.

### POST /device/commands/:id/ack

```json
{ "status": "done", "result": "watering started" }
```

`status` is `done` or `failed` (for example `"water tank low"`).

### GET /device/settings

```json
{ "dry_raw": 2800, "wet_raw": 1200, "dry_pct": 35, "wet_pct": 60, "pulse_s": 10, "soak_s": 60,
  "max_run_s": 120, "fert_run_s": 15, "rinse_s": 10, "diversion_min": 60 }
```

The ESP32 downloads these at start-up, every 10 minutes and after a `reload_settings` command,
and saves them to flash so it still works after a restart without WiFi.

## Dashboard endpoints

If `DASHBOARD_TOKEN` is set in `backend/.env`, send `Authorization: Bearer <token>`.

| Method | Path | Purpose |
|---|---|---|
| GET | /health | backend is running |
| GET | /status | everything for the overview page |
| GET | /readings?from=&to=&bucket= | moisture history (`bucket=5m`, `1h`; ranges over 2 days are averaged per hour) |
| GET | /events?from=&to=&type= | event history (default: last 7 days) |
| GET / POST | /commands | list commands / send `{ "type": "water_now" \| "start_fertigation" \| "stop_all" }` |
| GET / PUT | /settings | view / change settings (only the fields sent are changed) |
| POST | /tank-b/refilled | reset the fertilizer tank estimate |
| GET | /predictions/latest | latest prediction |
| GET | /predictions?from=&to= | predictions with their errors |
| GET | /predictions/accuracy | average error, grouped by how far ahead the prediction was made |
| POST | /predictions/run | run the prediction now (normally every 30 min) |
| GET | /alerts?open=true | alerts |
| PATCH | /alerts/:id/ack | mark an alert as handled |
| GET / POST | /water-balance | daily water balance (manual values in mL) |
| GET / POST | /lab-tests | salt (EC) and pH results |
| GET | /export/:table.csv | CSV of readings, events, predictions, alerts, commands, water_balance_daily, lab_tests |

## How the prediction works (for the report and the defence)

1. Take the moisture readings since the last watering (skipping the first 10 minutes while water spreads).
2. Fit a straight line (least squares). Its slope is the **drying rate** in % per hour.
3. Step forward in 15-minute steps, lowering the moisture by the drying rate, until it reaches the dry threshold.
   Each step is multiplied by a **weather factor**: forecast ET0 for that day ÷ ET0 for today (Open-Meteo,
   limited to 0.5–2). Hotter, drier days give a factor above 1.
4. Rain into the tank for the next 24 h = forecast rain (mm) × roof area (m²) → litres (1 mm on 1 m² = 1 L).
5. When the automatic watering really happens, every prediction made since the previous watering gets its
   **error** in minutes. The dashboard shows the average error.

This is data-driven prediction, not AI. Without internet, step 3 uses a factor of 1.
