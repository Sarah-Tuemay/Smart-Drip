#include "controller.h"
#include <cstring>

namespace smartdrip {

float Controller::toPercent(int raw) const {
  if (s_.dryRaw == s_.wetRaw) return 0;
  float pct = (float)(s_.dryRaw - raw) * 100.0f / (float)(s_.dryRaw - s_.wetRaw);
  if (pct < 0) pct = 0;
  if (pct > 100) pct = 100;
  return pct;
}

Pump Controller::pumpOn() const {
  switch (state_) {
    case State::Pulse: return Pump::A;
    case State::Fert: return Pump::B;
    case State::Rinse: return Pump::A;
    default: return Pump::None;
  }
}

const char* Controller::stateName() const {
  switch (state_) {
    case State::Idle: return "idle";
    case State::Pulse: return "watering";
    case State::Soak: return "soaking";
    case State::Fert: return "fertigation";
    case State::Rinse: return "rinse";
  }
  return "?";
}

void Controller::startWatering(uint32_t now, Trigger t, float pct) {
  cycleStart_ = now;
  runMs_ = 0;
  pulses_ = 0;
  before_ = pct;
  trigger_ = t;
  beginPulse(now);
}

void Controller::beginPulse(uint32_t now) {
  uint32_t left = (uint32_t)s_.maxRunS * 1000 - runMs_;
  pulseLenMs_ = (uint32_t)s_.pulseS * 1000;
  if (pulseLenMs_ > left) pulseLenMs_ = left;
  pulses_++;
  state_ = State::Pulse;
  pumpStartMs_ = now;
  until_ = now + pulseLenMs_;
}

void Controller::finishWatering(uint32_t now, float pct, const char* reason) {
  Event e{EventType::Watering};
  e.startMs = cycleStart_;
  e.endMs = now;
  e.hasEnd = true;
  e.pump = Pump::A;
  e.runS = runMs_ / 1000.0f;
  e.trigger = trigger_;
  e.before = before_;
  e.after = pct;
  e.pulses = pulses_;
  e.reason = reason;
  emit(e);
  state_ = State::Idle;
  lastWateringEnd_ = now;
  everWatered_ = true;
  // The soil did not get wet within the time limit: maybe the sensor is out of the soil or a tube is off.
  // Do not keep pumping; wait 30 minutes before the next automatic watering. Same after a hard-limit stop.
  if (std::strcmp(reason, "max_run") == 0 || std::strcmp(reason, "safety") == 0) {
    cooldown_ = true;
    cooldownUntil_ = now + kMaxRunCooldownMs;
  }
}

Pump Controller::tick(uint32_t now, const Inputs& in) {
  // --- float switch: debounce, then report changes ---
  if (in.tankOk != tankCandidate_) {
    tankCandidate_ = in.tankOk;
    tankChangedAt_ = now;
  }
  if (tankCandidate_ != tankOk_ && reached(now, tankChangedAt_ + kTankDebounceMs)) {
    tankOk_ = tankCandidate_;
    Event e{tankOk_ ? EventType::TankRefilled : EventType::TankLow};
    e.startMs = now;
    emit(e);
  }

  // --- sensor fault: report once, again only after it has recovered ---
  if (!in.sensorOk && !faultReported_) {
    Event e{EventType::SensorFault};
    e.startMs = now;
    e.raw = in.raw;
    emit(e);
    faultReported_ = true;
  } else if (in.sensorOk) {
    faultReported_ = false;
  }

  // --- hard limit: no pump may run longer than kPumpHardLimitMs, whatever the state machine says ---
  if (pumpOn() != Pump::None && reached(now, pumpStartMs_ + kPumpHardLimitMs)) {
    Event e{EventType::SafetyStop};
    e.startMs = now;
    e.reason = "pump ran longer than the hard limit";
    emit(e);
    if (state_ == State::Pulse) {
      runMs_ += now - pumpStartMs_;
      finishWatering(now, in.pct, "safety");
    }
    state_ = State::Idle;
    return Pump::None;
  }

  if (cooldown_ && reached(now, cooldownUntil_)) cooldown_ = false;

  switch (state_) {
    case State::Idle: {
      bool rested = !everWatered_ || reached(now, lastWateringEnd_ + (uint32_t)s_.soakS * 1000);
      if (in.sensorOk && tankOk_ && !cooldown_ && rested && in.pct < s_.dryPct) {
        startWatering(now, Trigger::Auto, in.pct);
      }
      break;
    }
    case State::Pulse:
      if (!tankOk_) {
        runMs_ += now - pumpStartMs_;
        Event e{EventType::SafetyStop};
        e.startMs = now;
        e.reason = "water tank low during watering";
        emit(e);
        finishWatering(now, in.pct, "tank_low");
      } else if (reached(now, until_)) {
        runMs_ += pulseLenMs_;
        state_ = State::Soak;
        until_ = now + (uint32_t)s_.soakS * 1000;
      }
      break;
    case State::Soak:
      if (reached(now, until_)) {
        if (!in.sensorOk) finishWatering(now, in.pct, "sensor_fault");
        else if (in.pct >= s_.wetPct) finishWatering(now, in.pct, "wet");
        else if (runMs_ >= (uint32_t)s_.maxRunS * 1000) finishWatering(now, in.pct, "max_run");
        else if (!tankOk_) finishWatering(now, in.pct, "tank_low");
        else beginPulse(now);
      }
      break;
    case State::Fert:
      if (reached(now, until_)) {
        Event e{EventType::Fertigation};
        e.startMs = cycleStart_;
        e.endMs = now;
        e.hasEnd = true;
        e.pump = Pump::B;
        e.runS = s_.fertRunS;
        e.trigger = trigger_;
        emit(e);
        // Rinse straight away so fertilizer does not sit in the drip line and clog the emitters.
        state_ = State::Rinse;
        rinseStart_ = now;
        pumpStartMs_ = now;
        until_ = now + (uint32_t)s_.rinseS * 1000;
      }
      break;
    case State::Rinse:
      if (!tankOk_) {  // do not run pump A dry
        Event e{EventType::SafetyStop};
        e.startMs = now;
        e.reason = "water tank low during rinse";
        emit(e);
        state_ = State::Idle;
        lastWateringEnd_ = now;
        everWatered_ = true;
      } else if (reached(now, until_)) {
        Event r{EventType::Rinse};
        r.startMs = rinseStart_;
        r.endMs = now;
        r.hasEnd = true;
        r.pump = Pump::A;
        r.runS = s_.rinseS;
        r.trigger = trigger_;
        emit(r);
        Event d{EventType::Diversion};
        d.startMs = now;
        d.endMs = now + (uint32_t)s_.diversionMin * 60000;
        d.hasEnd = true;
        d.trigger = trigger_;
        emit(d);
        state_ = State::Idle;
        lastWateringEnd_ = now;
        everWatered_ = true;
      }
      break;
  }
  return pumpOn();
}

CommandResult Controller::command(CommandType type, uint32_t now, const Inputs& in) {
  switch (type) {
    case CommandType::WaterNow:
      if (state_ != State::Idle) return {false, "busy"};
      if (!tankOk_) return {false, "water tank low"};
      if (!in.sensorOk) return {false, "sensor fault"};
      startWatering(now, Trigger::Manual, in.pct);
      return {true, "watering started"};
    case CommandType::StartFertigation:
      if (state_ != State::Idle) return {false, "busy"};
      if (!tankOk_) return {false, "water tank low (needed for rinse)"};
      cycleStart_ = now;
      trigger_ = Trigger::Manual;
      state_ = State::Fert;
      pumpStartMs_ = now;
      until_ = now + (uint32_t)s_.fertRunS * 1000;
      return {true, "fertigation started"};
    case CommandType::StopAll: {
      if (state_ == State::Pulse) runMs_ += now - pumpStartMs_;
      if (state_ == State::Pulse || state_ == State::Soak) finishWatering(now, in.pct, "stopped");
      state_ = State::Idle;
      Event e{EventType::SafetyStop};
      e.startMs = now;
      e.reason = "stop button on dashboard";
      emit(e);
      return {true, "all pumps off"};
    }
    case CommandType::ReloadSettings:
      return {true, "settings reloaded"};  // main.cpp downloads them
    default:
      return {false, "unknown command"};
  }
}

const char* eventTypeName(EventType t) {
  switch (t) {
    case EventType::Watering: return "watering";
    case EventType::Fertigation: return "fertigation";
    case EventType::Rinse: return "rinse";
    case EventType::Diversion: return "diversion";
    case EventType::TankLow: return "tank_low";
    case EventType::TankRefilled: return "tank_refilled";
    case EventType::SensorFault: return "sensor_fault";
    case EventType::SafetyStop: return "safety_stop";
    case EventType::Reboot: return "reboot";
    case EventType::WifiReconnect: return "wifi_reconnect";
  }
  return "unknown";
}

CommandType parseCommand(const char* s) {
  if (!s) return CommandType::Unknown;
  if (std::strcmp(s, "water_now") == 0) return CommandType::WaterNow;
  if (std::strcmp(s, "start_fertigation") == 0) return CommandType::StartFertigation;
  if (std::strcmp(s, "stop_all") == 0) return CommandType::StopAll;
  if (std::strcmp(s, "reload_settings") == 0) return CommandType::ReloadSettings;
  return CommandType::Unknown;
}

}  // namespace smartdrip
