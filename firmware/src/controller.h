// SmartDrip control logic.
//
// This file has NO Arduino code on purpose: it can be compiled and tested on a laptop
// (see test/test_controller.cpp). main.cpp reads the sensors, calls tick() and switches the pumps.
// The simulator (simulator/simulator.mjs) uses exactly the same rules.
#pragma once
#include <cstdint>

namespace smartdrip {

enum class Pump : uint8_t { None, A, B };  // only one pump can ever be on
enum class Trigger : uint8_t { Auto, Manual };
enum class EventType : uint8_t {
  Watering, Fertigation, Rinse, Diversion, TankLow, TankRefilled, SensorFault, SafetyStop, Reboot, WifiReconnect
};
enum class CommandType : uint8_t { WaterNow, StartFertigation, StopAll, ReloadSettings, Unknown };

// Downloaded from the backend (GET /api/device/settings). Defaults are used until the first download.
struct Settings {
  int dryRaw = 2800;        // raw ADC in dry soil (capacitive sensors read HIGH when dry)
  int wetRaw = 1200;        // raw ADC in saturated soil
  float dryPct = 35;        // start watering below this
  float wetPct = 60;        // stop watering at this
  uint16_t pulseS = 10;     // pump time per pulse
  uint16_t soakS = 60;      // wait between pulses so water can spread before measuring again
  uint16_t maxRunS = 120;   // safety: total pump time per watering
  uint16_t fertRunS = 15;   // pump B time per fertigation
  uint16_t rinseS = 10;     // pump A rinse after fertigation (clears fertilizer from the line)
  uint16_t diversionMin = 60;  // drainage goes to the separate container for this long after feeding
};

// One sensor snapshot, taken by main.cpp before each tick().
struct Inputs {
  int raw = 0;           // averaged ADC reading
  float pct = 0;         // moisture %, from raw and the calibration
  bool sensorOk = true;  // false if raw is out of range (unplugged or shorted)
  bool tankOk = true;    // float switch in water tank A
};

// Something that happened. main.cpp turns times (ms since boot) into Unix time when sending.
struct Event {
  explicit Event(EventType t = EventType::Reboot) : type(t) {}
  EventType type;
  uint32_t startMs = 0;
  uint32_t endMs = 0;
  bool hasEnd = false;
  Pump pump = Pump::None;
  float runS = 0;
  Trigger trigger = Trigger::Auto;
  // details (only some are used, depending on the type)
  float before = -1, after = -1;
  uint8_t pulses = 0;
  int raw = -1;
  uint32_t offlineS = 0;  // wifi_reconnect only
  const char* reason = nullptr;
};

struct CommandResult {
  bool ok;
  const char* message;
};

class Controller {
 public:
  using EventSink = void (*)(const Event&);

  // Safety constants (not configurable from the dashboard on purpose).
  static constexpr uint32_t kTankDebounceMs = 5000;         // float must stay changed for 5 s
  static constexpr uint32_t kMaxRunCooldownMs = 30 * 60000;  // after a watering hit max_run, wait 30 min
  static constexpr uint32_t kPumpHardLimitMs = 125000;       // no single pump run can exceed this

  explicit Controller(EventSink sink) : sink_(sink) {}

  void setSettings(const Settings& s) { s_ = s; }
  const Settings& settings() const { return s_; }

  // Moisture % from a raw reading using the current calibration (clamped 0-100).
  float toPercent(int raw) const;

  // Call often (every loop, at least once per second). Returns the pump that must be ON now.
  Pump tick(uint32_t nowMs, const Inputs& in);

  // Dashboard commands.
  CommandResult command(CommandType type, uint32_t nowMs, const Inputs& in);

  Pump pumpOn() const;
  bool busy() const { return state_ != State::Idle; }
  const char* stateName() const;

 private:
  enum class State : uint8_t { Idle, Pulse, Soak, Fert, Rinse };

  void startWatering(uint32_t now, Trigger t, float pct);
  void beginPulse(uint32_t now);
  void finishWatering(uint32_t now, float pct, const char* reason);
  void emit(const Event& e) { if (sink_) sink_(e); }
  static bool reached(uint32_t now, uint32_t until) { return (int32_t)(now - until) >= 0; }  // millis() overflow safe

  EventSink sink_;
  Settings s_;
  State state_ = State::Idle;
  uint32_t until_ = 0;          // end of the current pulse / soak / fert / rinse
  uint32_t pumpStartMs_ = 0;    // for the hard limit
  uint32_t pulseLenMs_ = 0;

  // current watering or fertigation cycle
  uint32_t cycleStart_ = 0;
  uint32_t rinseStart_ = 0;
  uint32_t runMs_ = 0;
  uint8_t pulses_ = 0;
  float before_ = 0;
  Trigger trigger_ = Trigger::Auto;

  uint32_t lastWateringEnd_ = 0;
  bool everWatered_ = false;
  uint32_t cooldownUntil_ = 0;
  bool cooldown_ = false;

  // float switch debounce and sensor fault reporting
  bool tankOk_ = true;
  bool tankCandidate_ = true;
  uint32_t tankChangedAt_ = 0;
  bool faultReported_ = false;
};

const char* eventTypeName(EventType t);
CommandType parseCommand(const char* s);

}  // namespace smartdrip
