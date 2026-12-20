# SmartDrip firmware (ESP32)

Starting point for the ECE team. Natnael owns this code: test it on the real circuit, tune it and be ready to
explain every part in the defence.

## Files

| File | What it does |
|---|---|
| `include/config.h` | pins, float switch direction, timings, buffer sizes |
| `include/secrets.example.h` | copy to `secrets.h`: WiFi, server URL, device key |
| `src/controller.h/.cpp` | **all control decisions**: pulse watering, fertigation → rinse → diversion, safety rules. No Arduino code, so it is tested on a laptop |
| `src/main.cpp` | hardware and network: sensor, float switch, pumps, WiFi, NTP, HTTP, buffering, watchdog |
| `src/ring_buffer.h` | keeps up to 12 h of readings while WiFi is down |
| `test/test_controller.cpp` | laptop tests for the control logic |

## Wiring (matches config.h)

| ESP32 pin | Connected to |
|---|---|
| GPIO 34 (ADC1) | moisture sensor AOUT. **Must be ADC1 (GPIO 32–39)**: ADC2 does not work with WiFi on |
| 3V3 / GND | moisture sensor VCC / GND |
| GPIO 25 | 220 Ω → gate of MOSFET A (IRLZ44N), 10 kΩ gate → GND |
| GPIO 26 | 220 Ω → gate of MOSFET B (IRLZ44N), 10 kΩ gate → GND |
| GPIO 27 | float switch, other wire to GND (internal pull-up) |
| VIN (5 V) / GND | buck converter output, **set to 5.0 V with a multimeter first** |

Each pump: + to 5 V, − to MOSFET drain, source to GND. 1N4007 across each pump, stripe to +5 V.
Put a 470 µF capacitor across 5 V and GND near the ESP32, or it may restart when a pump starts
(the dashboard will show a `reboot` event with reason `brownout`).

## First upload

1. Install VS Code and the PlatformIO extension. Open this `firmware` folder.
2. Copy `include/secrets.example.h` to `include/secrets.h` and fill it in.
3. Click Upload (→), then the plug icon for the Serial Monitor (115200 baud).
4. You should see `[wifi] connected`, `[settings] ...` and a `[reading]` line every 30 s.

## Calibration (do this before trusting any watering)

1. Sensor in completely dry soil: note the `raw` value in the serial monitor (e.g. 2800).
2. Sensor in fully saturated soil: note `raw` (e.g. 1200).
3. Enter both on the dashboard Settings page. The ESP32 downloads them within 30 s.
4. Float switch: lift and drop the float and watch `tank ok/LOW`. If it is backwards, change
   `FLOAT_OK_LEVEL` in `config.h`.

## Safety rules (all in controller.cpp)

- Only one pump can be on at a time (the state machine has a single output).
- Pumps are switched off at the very start of `setup()`.
- Watering is pulses + soaking; it stops at the wet threshold or the maximum run time per watering.
- If the maximum run time is reached without the soil getting wet, no automatic watering for 30 minutes
  (sensor out of the soil or a tube off: do not keep pumping).
- No watering while the water tank is low (float switch, debounced 5 s) or the sensor reads out of range.
- Rinse stops if the water tank runs low, so Pump A never runs dry.
- Hard limit: no single pump run longer than 125 s, whatever the settings say.
- Watchdog: if the code freezes for 30 s the ESP32 restarts (pumps off).
- No network calls while a pump is running.
- Old dashboard commands (over 10 minutes) are ignored by the backend.

## Run the tests on a laptop

```bash
g++ -std=c++17 -Wall -I src test/test_controller.cpp src/controller.cpp -o test/build/test && ./test/build/test
```

## Not tested yet on real hardware

This code was checked by compiling the control logic on a laptop and type-checking `main.cpp` against the
Arduino API, but it has **not** been run on an ESP32 yet. Expect to fix small things during week 8:
pin choices, the float switch direction, sensor ranges and pump timings.
