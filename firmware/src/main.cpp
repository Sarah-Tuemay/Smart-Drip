// SmartDrip firmware for the ESP32.
//
// What it does:
//   - reads the capacitive moisture sensor and the float switch
//   - runs the control logic in controller.cpp (pulse watering, fertigation + rinse, safety rules)
//   - switches Pump A (water) and Pump B (fertilizer) through the MOSFETs
//   - sends readings and events to the backend, polls for dashboard commands, downloads settings
//   - keeps watering normally when WiFi is down, and buffers the data until it is back
//
// Rule: no network requests while a pump is running. HTTP calls can block for a few seconds,
// and a pump must never stay on longer than planned because the code was waiting for the network.

#include <Arduino.h>
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <WiFi.h>
#include <esp_task_wdt.h>
#include <time.h>

#include "config.h"
#include "controller.h"
#include "ring_buffer.h"

#if __has_include("secrets.h")
#include "secrets.h"
#else
#error "Copy include/secrets.example.h to include/secrets.h and fill in your WiFi and server details."
#endif

using namespace smartdrip;

struct Reading {
  uint32_t ms;  // millis() when taken; turned into Unix time when sent
  uint16_t raw;
  float pct;
  bool tankOk;
};

static RingBuffer<Reading, READING_BUFFER> readings;
static RingBuffer<Event, EVENT_BUFFER> events;
static void onEvent(const Event& e) {
  events.push(e);
  Serial.printf("[event] %s\n", eventTypeName(e.type));
}
static Controller controller(onEvent);
static Preferences prefs;
static Inputs inputs;

static uint32_t lastSensorMs = 0, lastReadingMs = 0, lastSendMs = 0, lastSettingsMs = 0, lastWifiTryMs = 0;
static uint32_t wifiLostMs = 0;
static bool wifiWasUp = false;
static bool settingsLoaded = false;

// ---------------------------------------------------------------- hardware

static void setPumps(Pump p) {
  // Switch OFF first, then ON, so both pumps are never on together even for a moment.
  if (p != Pump::A) digitalWrite(PIN_PUMP_A, LOW);
  if (p != Pump::B) digitalWrite(PIN_PUMP_B, LOW);
  if (p == Pump::A) digitalWrite(PIN_PUMP_A, HIGH);
  if (p == Pump::B) digitalWrite(PIN_PUMP_B, HIGH);
}

static int readSensorRaw() {
  uint32_t sum = 0;
  for (int i = 0; i < SENSOR_SAMPLES; i++) {
    sum += analogRead(PIN_SENSOR);
    delayMicroseconds(500);
  }
  return sum / SENSOR_SAMPLES;
}

static void readInputs() {
  inputs.raw = readSensorRaw();
  inputs.sensorOk = inputs.raw >= SENSOR_MIN_VALID && inputs.raw <= SENSOR_MAX_VALID;
  inputs.pct = controller.toPercent(inputs.raw);
  inputs.tankOk = digitalRead(PIN_FLOAT) == FLOAT_OK_LEVEL;
}

// ---------------------------------------------------------------- time

static bool timeSynced() { return time(nullptr) > 1700000000; }

// Unix time of a millis() timestamp. Works for the past and the future (diversion end).
static int64_t unixAt(uint32_t ms) {
  int32_t ageMs = (int32_t)(millis() - ms);
  return (int64_t)time(nullptr) - ageMs / 1000;
}

// ---------------------------------------------------------------- settings (saved to flash for offline boots)

static void saveSettings(const Settings& s) {
  prefs.begin("smartdrip", false);
  prefs.putBytes("settings", &s, sizeof(s));
  prefs.end();
}

static void loadSavedSettings() {
  Settings s;
  prefs.begin("smartdrip", true);
  if (prefs.getBytesLength("settings") == sizeof(s)) {
    prefs.getBytes("settings", &s, sizeof(s));
    controller.setSettings(s);
    Serial.println("[settings] loaded from flash");
  }
  prefs.end();
}

// ---------------------------------------------------------------- HTTP

static int http(const char* method, const String& path, const String& body, String* response) {
  HTTPClient client;
  client.setConnectTimeout(HTTP_TIMEOUT_MS);
  client.setTimeout(HTTP_TIMEOUT_MS);
  if (!client.begin(String(SERVER_URL) + path)) return -1;
  client.addHeader("Content-Type", "application/json");
  client.addHeader("X-Device-Key", DEVICE_KEY);
  int code = strcmp(method, "GET") == 0 ? client.GET() : client.POST(body);
  if (response && code > 0) *response = client.getString();
  client.end();
  esp_task_wdt_reset();
  if (code == 401) Serial.println("[http] 401: DEVICE_KEY does not match the backend");
  else if (code < 0) Serial.printf("[http] %s %s failed: %s\n", method, path.c_str(), HTTPClient::errorToString(code).c_str());
  return code;
}

static bool fetchSettings() {
  String resp;
  if (http("GET", "/device/settings", "", &resp) != 200) return false;
  JsonDocument doc;
  if (deserializeJson(doc, resp)) return false;
  // Field names must match SettingsService.forDevice() in the backend.
  Settings s;
  s.dryRaw = doc["dry_raw"] | s.dryRaw;
  s.wetRaw = doc["wet_raw"] | s.wetRaw;
  s.dryPct = doc["dry_pct"] | s.dryPct;
  s.wetPct = doc["wet_pct"] | s.wetPct;
  s.pulseS = doc["pulse_s"] | s.pulseS;
  s.soakS = doc["soak_s"] | s.soakS;
  s.maxRunS = doc["max_run_s"] | s.maxRunS;
  s.fertRunS = doc["fert_run_s"] | s.fertRunS;
  s.rinseS = doc["rinse_s"] | s.rinseS;
  s.diversionMin = doc["diversion_min"] | s.diversionMin;
  controller.setSettings(s);
  saveSettings(s);
  settingsLoaded = true;
  Serial.printf("[settings] dry %.1f%% wet %.1f%% pulse %us soak %us max %us\n", s.dryPct, s.wetPct, s.pulseS, s.soakS,
                s.maxRunS);
  return true;
}

static void sendReadings() {
  for (int batch = 0; batch < 5 && !readings.empty(); batch++) {
    size_t n = readings.size() < READINGS_PER_POST ? readings.size() : READINGS_PER_POST;
    JsonDocument doc;
    JsonArray arr = doc["readings"].to<JsonArray>();
    for (size_t i = 0; i < n; i++) {
      const Reading& r = readings.at(i);
      JsonObject o = arr.add<JsonObject>();
      o["t"] = (long)unixAt(r.ms);  // fits in 32 bits until 2038
      o["raw"] = r.raw;
      o["pct"] = roundf(r.pct * 10) / 10;
      o["tank_ok"] = r.tankOk;
    }
    String body;
    serializeJson(doc, body);
    int code = http("POST", "/device/readings", body, nullptr);
    if (code == 200 || code == 400) {
      if (code == 400) Serial.println("[http] backend rejected a batch of readings; dropping it");
      readings.popFront(n);
    } else {
      return;  // try again next time
    }
  }
}

static const char* triggerName(Trigger t) { return t == Trigger::Auto ? "auto" : "manual"; }

static void sendEvents() {
  if (events.empty()) return;
  size_t n = events.size() < 20 ? events.size() : 20;
  JsonDocument doc;
  JsonArray arr = doc["events"].to<JsonArray>();
  for (size_t i = 0; i < n; i++) {
    const Event& e = events.at(i);
    JsonObject o = arr.add<JsonObject>();
    o["type"] = eventTypeName(e.type);
    o["start"] = (long)unixAt(e.startMs);
    if (e.hasEnd) o["end"] = (long)unixAt(e.endMs);
    if (e.pump != Pump::None) {
      o["pump"] = e.pump == Pump::A ? "A" : "B";
      o["run_s"] = roundf(e.runS * 10) / 10;
    }
    JsonObject d = o["details"].to<JsonObject>();
    switch (e.type) {
      case EventType::Watering:
        o["trigger"] = triggerName(e.trigger);
        d["pulses"] = e.pulses;
        d["moisture_before"] = roundf(e.before * 10) / 10;
        d["moisture_after"] = roundf(e.after * 10) / 10;
        d["stop_reason"] = e.reason;
        break;
      case EventType::Fertigation:
      case EventType::Rinse:
      case EventType::Diversion:
        o["trigger"] = triggerName(e.trigger);
        break;
      case EventType::SensorFault:
        d["raw"] = e.raw;
        break;
      case EventType::SafetyStop:
      case EventType::Reboot:
        d["reason"] = e.reason ? e.reason : "unknown";
        break;
      case EventType::WifiReconnect:
        d["offline_s"] = e.offlineS;
        d["buffered"] = readings.size();
        break;
      default:
        break;
    }
    if (d.size() == 0) o.remove("details");
  }
  String body;
  serializeJson(doc, body);
  int code = http("POST", "/device/events", body, nullptr);
  if (code == 200 || code == 400) events.popFront(n);
}

static void pollCommands() {
  String resp;
  if (http("GET", "/device/commands", "", &resp) != 200) return;
  JsonDocument doc;
  if (deserializeJson(doc, resp)) return;
  for (JsonObject c : doc["commands"].as<JsonArray>()) {
    long id = c["id"] | 0L;
    const char* type = c["type"] | "";
    CommandType ct = parseCommand(type);
    CommandResult res{true, ""};
    if (ct == CommandType::ReloadSettings) {
      res = fetchSettings() ? CommandResult{true, "settings reloaded"} : CommandResult{false, "download failed"};
    } else {
      res = controller.command(ct, millis(), inputs);  // the pump itself switches on in loop(), after this
    }
    Serial.printf("[command] %s: %s\n", type, res.message);
    JsonDocument ack;
    ack["status"] = res.ok ? "done" : "failed";
    ack["result"] = res.message;
    String body;
    serializeJson(ack, body);
    http("POST", String("/device/commands/") + id + "/ack", body, nullptr);
  }
}

// ---------------------------------------------------------------- WiFi

static void handleWifi(uint32_t now) {
  bool up = WiFi.status() == WL_CONNECTED;
  digitalWrite(PIN_LED, up ? HIGH : LOW);
  if (up && !wifiWasUp) {
    Serial.printf("[wifi] connected, IP %s\n", WiFi.localIP().toString().c_str());
    uint32_t offlineS = (now - wifiLostMs) / 1000;
    if (wifiLostMs != 0 && offlineS >= 60) {
      Event e{EventType::WifiReconnect};
      e.startMs = now;
      e.offlineS = offlineS;
      onEvent(e);
    }
  }
  if (!up && wifiWasUp) {
    wifiLostMs = now;
    Serial.println("[wifi] lost; watering continues, data is buffered");
  }
  if (!up && now - lastWifiTryMs > WIFI_RETRY_MS) {
    lastWifiTryMs = now;
    WiFi.disconnect();
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  }
  wifiWasUp = up;
}

static const char* resetReason() {
  switch (esp_reset_reason()) {
    case ESP_RST_POWERON: return "power on";
    case ESP_RST_SW: return "software restart";
    case ESP_RST_PANIC: return "crash (panic)";
    case ESP_RST_TASK_WDT: return "watchdog";
    case ESP_RST_BROWNOUT: return "brownout: supply voltage dropped (check the 5 V supply and capacitor)";
    default: return "other";
  }
}

// ---------------------------------------------------------------- setup / loop

void setup() {
  // Pumps OFF before anything else.
  pinMode(PIN_PUMP_A, OUTPUT);
  pinMode(PIN_PUMP_B, OUTPUT);
  setPumps(Pump::None);
  pinMode(PIN_FLOAT, INPUT_PULLUP);
  pinMode(PIN_LED, OUTPUT);

  Serial.begin(115200);
  delay(200);
  Serial.println("\nSmartDrip starting");

  analogReadResolution(12);
  analogSetPinAttenuation(PIN_SENSOR, ADC_11db);  // full 0-3.3 V range

  // Watchdog: if the code freezes for 30 s, the ESP32 restarts (and the pumps go off).
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  esp_task_wdt_config_t wdt = {.timeout_ms = 30000, .idle_core_mask = 0, .trigger_panic = true};
  esp_task_wdt_reconfigure(&wdt);
#else
  esp_task_wdt_init(30, true);
#endif
  esp_task_wdt_add(NULL);

  loadSavedSettings();
  readInputs();

  Event boot{EventType::Reboot};
  boot.startMs = millis();
  boot.reason = resetReason();
  onEvent(boot);

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  configTime(0, 0, "pool.ntp.org", "time.google.com");  // UTC; the backend handles the time zone
}

void loop() {
  esp_task_wdt_reset();
  uint32_t now = millis();

  if (now - lastSensorMs >= 1000) {
    lastSensorMs = now;
    readInputs();
  }

  // Control logic first, every loop. This keeps working without WiFi.
  Pump pump = controller.tick(now, inputs);
  setPumps(pump);

  if (now - lastReadingMs >= READING_INTERVAL_MS) {
    lastReadingMs = now;
    if (inputs.sensorOk) readings.push({now, (uint16_t)inputs.raw, inputs.pct, inputs.tankOk});
    Serial.printf("[reading] raw %d  %.1f%%  tank %s  state %s  buffered %u\n", inputs.raw, inputs.pct,
                  inputs.tankOk ? "ok" : "LOW", controller.stateName(), (unsigned)readings.size());
  }

  handleWifi(now);

  // Network only when WiFi is up, the clock is set and NO pump is running.
  bool canTalk = WiFi.status() == WL_CONNECTED && timeSynced() && controller.pumpOn() == Pump::None;
  if (canTalk && (!settingsLoaded || now - lastSettingsMs >= SETTINGS_INTERVAL_MS)) {
    lastSettingsMs = now;
    fetchSettings();
  }
  if (canTalk && now - lastSendMs >= SEND_INTERVAL_MS) {
    lastSendMs = now;
    sendEvents();
    sendReadings();
    pollCommands();
  }

  delay(20);
}
