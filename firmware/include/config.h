// SmartDrip hardware configuration. Change pins here if the wiring is different.
#pragma once

// ---------- pins ----------
// The moisture sensor MUST be on an ADC1 pin (GPIO 32-39). ADC2 pins do not work while WiFi is on.
#define PIN_SENSOR 34
#define PIN_PUMP_A 25          // MOSFET gate for Pump A (water), through a 220 ohm resistor
#define PIN_PUMP_B 26          // MOSFET gate for Pump B (fertilizer), through a 220 ohm resistor
#define PIN_FLOAT 27           // float switch to GND, internal pull-up
#define PIN_LED 2              // on-board LED: on = WiFi connected

// Float switch: which level means "enough water"? Test it: lift the float and read the serial log.
// LOW  = switch closes (connects to GND) when the water level is OK.
// HIGH = switch opens when the water level is OK.
#define FLOAT_OK_LEVEL LOW

// ---------- sensor ----------
#define SENSOR_SAMPLES 16      // readings averaged per measurement (single readings are noisy)
#define SENSOR_MIN_VALID 100   // below this the sensor is probably shorted
#define SENSOR_MAX_VALID 4000  // above this the sensor is probably unplugged (reads near 4095)

// ---------- timing ----------
#define READING_INTERVAL_MS 30000UL    // store one reading every 30 s
#define SEND_INTERVAL_MS 30000UL       // send buffered data and check for commands every 30 s
#define SETTINGS_INTERVAL_MS 600000UL  // download settings every 10 min (also on reload_settings)
#define HTTP_TIMEOUT_MS 5000
#define WIFI_RETRY_MS 15000UL

// ---------- buffers (kept in RAM while WiFi is down) ----------
#define READING_BUFFER 1440            // 12 hours at one reading every 30 s
#define EVENT_BUFFER 64
#define READINGS_PER_POST 60
