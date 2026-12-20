// Tests for the control logic, run on a laptop (no ESP32 needed):
//
//   g++ -std=c++17 -Wall -I src test/test_controller.cpp src/controller.cpp -o test/build/test && ./test/build/test
//
// A simple soil model stands in for the real plant: each second of Pump A raises moisture.

#include <cmath>
#include <cstdio>
#include <cstring>
#include <vector>

#include "controller.h"

using namespace smartdrip;

static std::vector<Event> got;
static void sink(const Event& e) { got.push_back(e); }

static int failures = 0;
#define CHECK(cond)                                                       \
  do {                                                                    \
    if (!(cond)) {                                                        \
      std::printf("  FAIL line %d: %s\n", __LINE__, #cond);               \
      failures++;                                                         \
    }                                                                     \
  } while (0)

static const Event* find(EventType t) {
  for (auto& e : got)
    if (e.type == t) return &e;
  return nullptr;
}
static int count(EventType t) {
  int n = 0;
  for (auto& e : got) n += e.type == t;
  return n;
}

struct World {
  Controller c{sink};
  Inputs in;
  uint32_t now = 1000;
  float gainPerS = 0.6f;  // moisture % added per second of Pump A
  uint32_t pumpAms = 0, pumpBms = 0;
  bool bothOn = false;

  World() {
    got.clear();
    in.pct = 50;
    in.raw = 2000;
  }
  // advance time in 100 ms steps
  void run(uint32_t ms) {
    for (uint32_t t = 0; t < ms; t += 100) {
      Pump p = c.tick(now, in);
      if (p == Pump::A) {
        pumpAms += 100;
        in.pct += gainPerS / 10;
      }
      if (p == Pump::B) pumpBms += 100;
      now += 100;
    }
  }
};

static void test_auto_watering_stops_when_wet() {
  std::puts("auto watering stops when wet");
  World w;
  w.in.pct = 30;  // below dry (35)
  w.run(1000);
  CHECK(w.c.pumpOn() == Pump::A);
  w.run(15 * 60000);
  const Event* e = find(EventType::Watering);
  CHECK(e != nullptr);
  if (e) {
    CHECK(std::strcmp(e->reason, "wet") == 0);
    CHECK(e->trigger == Trigger::Auto);
    CHECK(e->after >= 60);
    CHECK(std::fabs(e->runS - w.pumpAms / 1000.0f) < 0.2f);  // reported run time = real pump time
    CHECK(e->pulses == 5);                                    // 30% -> 60% at 6% per 10 s pulse
  }
  CHECK(!w.c.busy());
}

static void test_max_run_and_cooldown() {
  std::puts("stops at max run time, then waits 30 minutes");
  World w;
  w.gainPerS = 0;  // sensor out of the soil: moisture never rises
  w.in.pct = 20;
  w.run(15 * 60000);  // 12 pulses x (10 s pump + 60 s soak) = 14 min
  const Event* e = find(EventType::Watering);
  CHECK(e != nullptr);
  if (e) {
    CHECK(e->pulses == 12);
    CHECK(std::strcmp(e->reason, "max_run") == 0);
    CHECK(std::fabs(e->runS - 120) < 0.2f);
  }
  CHECK(w.pumpAms <= 120000);
  w.run(15 * 60000);  // still inside the 30 min cooldown
  CHECK(count(EventType::Watering) == 1);
  CHECK(w.pumpAms <= 120000);
  w.run(20 * 60000);  // cooldown over: tries again
  CHECK(count(EventType::Watering) >= 1 && w.pumpAms > 120000);
}

static void test_tank_low_stops_pump() {
  std::puts("water tank low stops the pump and blocks watering");
  World w;
  w.in.pct = 30;
  w.run(3000);
  CHECK(w.c.pumpOn() == Pump::A);
  w.in.tankOk = false;
  w.run(4000);  // debounce not over yet
  CHECK(find(EventType::TankLow) == nullptr);
  w.run(2000);
  CHECK(find(EventType::TankLow) != nullptr);
  CHECK(w.c.pumpOn() == Pump::None);
  const Event* e = find(EventType::Watering);
  CHECK(e && std::strcmp(e->reason, "tank_low") == 0);
  uint32_t before = w.pumpAms;
  w.run(10 * 60000);
  CHECK(w.pumpAms == before);  // no watering while the tank is low
  w.in.tankOk = true;
  w.run(6000);
  CHECK(find(EventType::TankRefilled) != nullptr);
}

static void test_fertigation_rinse_diversion() {
  std::puts("fertigation: pump B, then rinse with pump A, then diversion");
  World w;
  w.in.pct = 50;
  CommandResult r = w.c.command(CommandType::StartFertigation, w.now, w.in);
  CHECK(r.ok);
  w.run(5000);
  CHECK(w.c.pumpOn() == Pump::B);
  CHECK(!w.c.command(CommandType::WaterNow, w.now, w.in).ok);  // busy
  w.run(30000);
  CHECK(!w.c.busy());
  CHECK(std::fabs(w.pumpBms / 1000.0f - 15) < 0.2f);
  CHECK(std::fabs(w.pumpAms / 1000.0f - 10) < 0.2f);
  const Event* f = find(EventType::Fertigation);
  const Event* rinse = find(EventType::Rinse);
  const Event* d = find(EventType::Diversion);
  CHECK(f && rinse && d);
  if (f && rinse) CHECK(rinse->startMs >= f->endMs);
  if (d) CHECK(d->endMs - d->startMs == 60u * 60000u);
}

static void test_stop_all() {
  std::puts("stop button turns everything off");
  World w;
  w.in.pct = 30;
  w.run(2000);
  CHECK(w.c.pumpOn() == Pump::A);
  CHECK(w.c.command(CommandType::StopAll, w.now, w.in).ok);
  CHECK(w.c.pumpOn() == Pump::None);
  const Event* e = find(EventType::Watering);
  CHECK(e && std::strcmp(e->reason, "stopped") == 0);
  CHECK(find(EventType::SafetyStop) != nullptr);
}

static void test_sensor_fault() {
  std::puts("sensor fault: no watering, reported once");
  World w;
  w.in.sensorOk = false;
  w.in.raw = 4095;
  w.in.pct = 0;  // would look bone dry
  w.run(5 * 60000);
  CHECK(w.pumpAms == 0);
  CHECK(count(EventType::SensorFault) == 1);
  CHECK(!w.c.command(CommandType::WaterNow, w.now, w.in).ok);
}

static void test_manual_watering() {
  std::puts("manual watering works above the dry threshold");
  World w;
  w.in.pct = 45;
  CHECK(w.c.command(CommandType::WaterNow, w.now, w.in).ok);
  w.run(10 * 60000);
  const Event* e = find(EventType::Watering);
  CHECK(e && e->trigger == Trigger::Manual && std::strcmp(e->reason, "wet") == 0);
}

static void test_millis_overflow() {
  std::puts("works across the millis() overflow (after 49.7 days)");
  World w;
  w.now = 0xFFFFFFFFu - 4000;
  w.in.pct = 30;
  w.run(15 * 60000);
  const Event* e = find(EventType::Watering);
  CHECK(e && std::strcmp(e->reason, "wet") == 0);
  if (e) CHECK(std::fabs(e->runS - w.pumpAms / 1000.0f) < 0.2f);
}

static void test_hard_limit() {
  std::puts("hard limit stops a pump even with a wrong setting");
  World w;
  Settings s;
  s.pulseS = 300;  // a mistaken setting
  s.maxRunS = 900;
  w.c.setSettings(s);
  w.gainPerS = 0;
  w.in.pct = 20;
  w.run(10 * 60000);
  CHECK(find(EventType::SafetyStop) != nullptr);
  CHECK(w.pumpAms <= Controller::kPumpHardLimitMs + 100);
}

static void test_percent() {
  std::puts("raw to percent");
  Controller c(sink);
  CHECK(std::fabs(c.toPercent(2800) - 0) < 0.01f);
  CHECK(std::fabs(c.toPercent(1200) - 100) < 0.01f);
  CHECK(std::fabs(c.toPercent(2000) - 50) < 0.01f);
  CHECK(c.toPercent(4000) == 0);
  CHECK(c.toPercent(500) == 100);
}

int main() {
  test_percent();
  test_auto_watering_stops_when_wet();
  test_max_run_and_cooldown();
  test_tank_low_stops_pump();
  test_fertigation_rinse_diversion();
  test_stop_all();
  test_sensor_fault();
  test_manual_watering();
  test_millis_overflow();
  test_hard_limit();
  std::printf(failures ? "\n%d check(s) FAILED\n" : "\nAll tests passed\n", failures);
  return failures ? 1 : 0;
}
