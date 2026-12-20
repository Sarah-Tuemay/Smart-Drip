#!/usr/bin/env node
/**
 * SmartDrip simulator: a fake ESP32 for testing the backend and dashboard before the hardware is ready.
 *
 * It uses the SAME control logic and the SAME data format as the firmware (firmware/src/controller.cpp):
 * pulse watering with soaking, fertigation -> rinse -> drainage diversion, float switch, sensor fault,
 * buffering while "WiFi" is down, polling and acknowledging commands.
 *
 *   node simulator.mjs                      # live: one reading every 30 s, in real time
 *   node simulator.mjs --backfill 48        # first create 48 hours of history, then go live
 *   node simulator.mjs --backfill 48 --no-live
 *   node simulator.mjs --wifi-drop 5        # live, and lose WiFi for 5 minutes after 2 minutes
 *
 * Options: --url http://127.0.0.1:3000/api  --key <DEVICE_KEY>  --interval 30
 */

// ---------- options ----------
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const flag = (name) => args.includes(`--${name}`);
// 127.0.0.1, not localhost: on Windows, Node may try IPv6 (::1) first and fail to connect.
const URL_BASE = opt('url', process.env.SMARTDRIP_URL ?? 'http://127.0.0.1:3000/api');
const KEY = opt('key', process.env.DEVICE_KEY ?? 'change-me-device-key');
const INTERVAL_S = Number(opt('interval', 30));
const BACKFILL_H = Number(opt('backfill', 0));
const WIFI_DROP_MIN = Number(opt('wifi-drop', 0));
const LIVE = !flag('no-live');

// ---------- the simulated greenhouse ----------
class Plant {
  constructor(startPct = 55) {
    this.pct = startPct;    // true soil moisture %
    this.tankMl = 5000;     // water tank A
    this.pendingMl = 0;     // water still soaking in
    this.refillAt = null;   // when the "farmer" refills an empty tank
    this.sensorBrokenUntil = 0;
  }
  /** Drying is faster around midday (sun), slower at night. */
  step(dtS, t) {
    const hour = new Date(t * 1000).getHours() + new Date(t * 1000).getMinutes() / 60;
    const sun = Math.max(0, Math.sin(((hour - 6) / 12) * Math.PI)); // 0 at night, 1 at noon
    const ratePerH = 0.6 + 3.2 * sun; // % per hour: a small planter in a warm greenhouse
    this.pct -= (ratePerH * dtS) / 3600;
    // water pumped earlier spreads into the soil over a few minutes
    const soak = Math.min(this.pendingMl, (this.pendingMl * dtS) / 40 + 0.01);
    this.pendingMl -= soak;
    this.pct = Math.min(95, this.pct + soak * 0.03);
    // 20% of the water drains, passes the filter and returns to the tank
    this.tankMl += soak * 0.2;
    if (this.refillAt && t >= this.refillAt) {
      this.tankMl = 5000;
      this.refillAt = null;
    }
    this.pct = Math.max(5, this.pct);
  }
  pump(pump, ml) {
    if (pump === 'A') this.tankMl = Math.max(0, this.tankMl - ml);
    this.pendingMl += ml;
  }
  readRaw(t, dryRaw, wetRaw) {
    if (t < this.sensorBrokenUntil) return 4095; // unplugged sensor reads full scale
    const noisy = this.pct + (Math.random() - 0.5) * 0.8;
    return Math.round(dryRaw - (noisy / 100) * (dryRaw - wetRaw));
  }
  tankOk() {
    return this.tankMl > 800;
  }
}

// ---------- same logic as firmware/src/controller.cpp ----------
const State = { IDLE: 'idle', PULSE: 'pulse', SOAK: 'soak', FERT: 'fert', RINSE: 'rinse' };

class Controller {
  constructor(settings, emit) {
    this.s = settings;
    this.emit = emit; // (event) => void
    this.state = State.IDLE;
    this.until = 0;
    this.cycle = null;
    this.lastWateringEnd = 0;
    this.cooldownUntil = 0; // after a watering hits max_run, wait 30 min (sensor out of soil? tube off?)
  }

  pumpOn() {
    return this.state === State.PULSE ? 'A' : this.state === State.FERT ? 'B' : this.state === State.RINSE ? 'A' : null;
  }

  startWatering(t, trigger, pct) {
    this.cycle = { kind: 'watering', start: t, runS: 0, pulses: 0, before: pct, trigger };
    this.beginPulse(t);
  }

  beginPulse(t) {
    this.state = State.PULSE;
    this.cycle.pulses++;
    const left = this.s.max_run_s - this.cycle.runS;
    this.pulseLen = Math.min(this.s.pulse_s, left);
    this.until = t + this.pulseLen;
  }

  finishWatering(t, pct, reason) {
    const c = this.cycle;
    this.emit({
      type: 'watering', start: c.start, end: t, pump: 'A', run_s: c.runS, trigger: c.trigger,
      details: { pulses: c.pulses, moisture_before: round1(c.before), moisture_after: round1(pct), stop_reason: reason },
    });
    this.state = State.IDLE;
    this.cycle = null;
    this.lastWateringEnd = t;
    if (reason === 'max_run') this.cooldownUntil = t + 30 * 60;
  }

  /** Called once per second of simulated time. Returns the pump that should be on ('A', 'B' or null). */
  tick(t, pct, sensorOk, tankOk) {
    const s = this.s;
    switch (this.state) {
      case State.IDLE:
        if (sensorOk && tankOk && pct < s.dry_pct && t - this.lastWateringEnd > s.soak_s && t >= this.cooldownUntil) {
          this.startWatering(t, 'auto', pct);
        }
        break;
      case State.PULSE:
        if (!tankOk) {
          this.cycle.runS += this.pulseLen - (this.until - t);
          this.emit({ type: 'safety_stop', start: t, details: { reason: 'water tank low during watering' } });
          this.finishWatering(t, pct, 'tank_low');
        } else if (t >= this.until) {
          this.cycle.runS += this.pulseLen;
          this.state = State.SOAK;
          this.until = t + s.soak_s;
        }
        break;
      case State.SOAK:
        if (t >= this.until) {
          if (pct >= s.wet_pct) this.finishWatering(t, pct, 'wet');
          else if (this.cycle.runS >= s.max_run_s) this.finishWatering(t, pct, 'max_run');
          else if (!tankOk) this.finishWatering(t, pct, 'tank_low');
          else if (!sensorOk) this.finishWatering(t, pct, 'sensor_fault');
          else this.beginPulse(t);
        }
        break;
      case State.FERT:
        if (t >= this.until) {
          this.emit({ type: 'fertigation', start: this.cycle.start, end: t, pump: 'B', run_s: s.fert_run_s, trigger: this.cycle.trigger });
          this.state = State.RINSE;
          this.cycle.rinseStart = t;
          this.until = t + s.rinse_s;
        }
        break;
      case State.RINSE:
        if (!tankOk) {
          this.emit({ type: 'safety_stop', start: t, details: { reason: 'water tank low during rinse' } });
          this.state = State.IDLE;
          this.cycle = null;
          this.lastWateringEnd = t;
        } else if (t >= this.until) {
          this.emit({ type: 'rinse', start: this.cycle.rinseStart, end: t, pump: 'A', run_s: s.rinse_s, trigger: this.cycle.trigger });
          this.emit({ type: 'diversion', start: t, end: t + s.diversion_min * 60, trigger: this.cycle.trigger });
          this.state = State.IDLE;
          this.cycle = null;
          this.lastWateringEnd = t;
        }
        break;
    }
    return this.pumpOn();
  }

  /** Dashboard commands. Returns [ok, message]. */
  command(type, t, pct, tankOk, sensorOk = true) {
    switch (type) {
      case 'water_now':
        if (this.state !== State.IDLE) return [false, 'busy'];
        if (!tankOk) return [false, 'water tank low'];
        if (!sensorOk) return [false, 'sensor fault'];
        this.startWatering(t, 'manual', pct);
        return [true, 'watering started'];
      case 'start_fertigation':
        if (this.state !== State.IDLE) return [false, 'busy'];
        if (!tankOk) return [false, 'water tank low (needed for rinse)'];
        this.cycle = { kind: 'fert', start: t, trigger: 'manual' };
        this.state = State.FERT;
        this.until = t + this.s.fert_run_s;
        return [true, 'fertigation started'];
      case 'stop_all':
        if (this.state === State.PULSE || this.state === State.SOAK) this.finishWatering(t, pct, 'stopped');
        this.state = State.IDLE;
        this.cycle = null;
        this.emit({ type: 'safety_stop', start: t, details: { reason: 'stop button on dashboard' } });
        return [true, 'all pumps off'];
      default:
        return [false, `unknown command ${type}`];
    }
  }
}

// ---------- network (same JSON as the firmware) ----------
async function api(method, path, body) {
  const res = await fetch(`${URL_BASE}${path}`, {
    method,
    headers: { 'X-Device-Key': KEY, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

const readingBuf = [];
const eventBuf = [];
let wifiUp = true;

async function flush() {
  if (!wifiUp) return;
  while (readingBuf.length) {
    const batch = readingBuf.slice(0, 200);
    await api('POST', '/device/readings', { readings: batch });
    readingBuf.splice(0, batch.length);
  }
  while (eventBuf.length) {
    const batch = eventBuf.slice(0, 50);
    await api('POST', '/device/events', { events: batch });
    eventBuf.splice(0, batch.length);
  }
}

// ---------- main ----------
const round1 = (x) => Math.round(x * 10) / 10;
const log = (...a) => console.log(new Date().toLocaleTimeString(), ...a);

async function main() {
  let settings = await api('GET', '/device/settings');
  log('Settings from server:', JSON.stringify(settings));

  const plant = new Plant();
  const ctl = new Controller(settings, (e) => {
    eventBuf.push(e);
    log(`event ${e.type}${e.run_s !== undefined ? ` (${e.run_s} s pump ${e.pump})` : ''}`);
  });
  let lastTankOk = true;
  let lastSensorOk = true;
  let pctSeen = 50;

  /** One simulated second. */
  const second = (t) => {
    plant.step(1, t);
    const raw = plant.readRaw(t, settings.dry_raw, settings.wet_raw);
    const sensorOk = raw > 100 && raw < 4000;
    if (!sensorOk && lastSensorOk) eventBuf.push({ type: 'sensor_fault', start: t, details: { raw } });
    lastSensorOk = sensorOk;
    if (sensorOk) pctSeen = Math.max(0, Math.min(100, ((settings.dry_raw - raw) / (settings.dry_raw - settings.wet_raw)) * 100));
    const tankOk = plant.tankOk();
    if (tankOk !== lastTankOk) {
      eventBuf.push({ type: tankOk ? 'tank_refilled' : 'tank_low', start: t });
      if (!tankOk) plant.refillAt = t + 2 * 3600; // the farmer refills it two hours later
      lastTankOk = tankOk;
    }
    const pump = ctl.tick(t, pctSeen, sensorOk, tankOk);
    if (pump) plant.pump(pump, pump === 'A' ? 20 : 20); // mL per second (pump flow)
    return { raw, sensorOk, tankOk };
  };

  // 1) Backfill: simulate past hours quickly and send them as if they had been buffered.
  if (BACKFILL_H > 0) {
    const now = Math.floor(Date.now() / 1000);
    const start = now - BACKFILL_H * 3600;
    log(`Backfilling ${BACKFILL_H} h of history...`);
    for (let t = start; t < now; t++) {
      // one fertigation a day at 08:00, as a group member would start from the dashboard
      const d = new Date(t * 1000);
      if (d.getHours() === 8 && d.getMinutes() === 0 && d.getSeconds() === 0) {
        ctl.command('start_fertigation', t, pctSeen, plant.tankOk());
      }
      const r = second(t);
      if ((t - start) % INTERVAL_S === 0 && r.sensorOk) {
        readingBuf.push({ t, raw: r.raw, pct: round1(pctSeen), tank_ok: r.tankOk });
      }
      if (readingBuf.length >= 200) await flush();
    }
    await flush();
    log('Backfill done.');
  }
  if (!LIVE) return;

  // 2) Live: real time, one reading every INTERVAL_S seconds.
  await api('POST', '/device/events', { events: [{ type: 'reboot', start: Math.floor(Date.now() / 1000), details: { reason: 'simulator start' } }] });
  log(`Live: reading every ${INTERVAL_S} s. Press Ctrl+C to stop.`);
  const liveStart = Date.now();
  let offlineSince = null;
  let t = Math.floor(Date.now() / 1000);

  setInterval(async () => {
    const nowT = Math.floor(Date.now() / 1000);
    let r;
    while (t < nowT) r = second(++t);
    if (!r) return;

    // optional WiFi drop to test buffering
    if (WIFI_DROP_MIN > 0) {
      const minutes = (Date.now() - liveStart) / 60000;
      const down = minutes > 2 && minutes < 2 + WIFI_DROP_MIN;
      if (down && wifiUp) { wifiUp = false; offlineSince = t; log('WiFi DOWN (buffering readings)'); }
      if (!down && !wifiUp) {
        wifiUp = true;
        eventBuf.push({ type: 'wifi_reconnect', start: t, details: { offline_s: t - offlineSince, buffered: readingBuf.length } });
        log(`WiFi UP, sending ${readingBuf.length} buffered readings`);
      }
    }

    if (t % INTERVAL_S === 0) {
      if (r.sensorOk) readingBuf.push({ t, raw: r.raw, pct: round1(pctSeen), tank_ok: r.tankOk });
      log(`moisture ${round1(pctSeen)}%  raw ${r.raw}  tank ${r.tankOk ? 'ok' : 'LOW'}  state ${ctl.state}`);
      try {
        await flush();
        if (!wifiUp) return;
        // Network only while no pump is running, exactly like the firmware.
        if (ctl.pumpOn()) return;
        const { commands } = await api('GET', '/device/commands');
        for (const c of commands) {
          let ok = true, msg = 'settings reloaded';
          if (c.type === 'reload_settings') {
            settings = await api('GET', '/device/settings');
            ctl.s = settings;
          } else {
            [ok, msg] = ctl.command(c.type, t, pctSeen, plant.tankOk(), lastSensorOk);
          }
          log(`command ${c.type}: ${msg}`);
          await api('POST', `/device/commands/${c.id}/ack`, { status: ok ? 'done' : 'failed', result: msg });
        }
      } catch (err) {
        log('Network error (will retry):', err.message);
      }
    }
  }, 1000);
}

main().catch((err) => {
  console.error('Simulator stopped:', err.message);
  console.error('Is the backend running, and does --key match DEVICE_KEY in backend/.env?');
  process.exit(1);
});
