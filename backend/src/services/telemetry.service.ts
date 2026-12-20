import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { EventDto, ReadingDto } from '../common/dto';
import { rawToPercent } from '../common/util';
import { AlertsService } from './alerts.service';
import { SettingsService } from './settings.service';
import { PredictionService } from './prediction.service';

/** Stores what the ESP32 sends: readings and events. */
@Injectable()
export class TelemetryService {
  private readonly log = new Logger('Telemetry');

  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
    private readonly alerts: AlertsService,
    private readonly prediction: PredictionService,
  ) {}

  /** Saves a batch of readings. Re-sent readings (same time) are ignored, so retries are safe. */
  async saveReadings(deviceId: number, readings: ReadingDto[]) {
    const s = await this.settings.get(deviceId);
    const maxT = Date.now() / 1000 + 3600;
    if (readings.some((r) => r.t > maxT)) throw new BadRequestException('Reading time is in the future: check NTP');

    const rows = await this.db.query<{ id: number }>(
      `INSERT INTO readings (device_id, recorded_at, moisture_raw, moisture_pct, water_tank_ok)
       SELECT $1, to_timestamp(x.t), x.raw, x.pct, x.ok
       FROM unnest($2::float8[], $3::int[], $4::real[], $5::bool[]) AS x(t, raw, pct, ok)
       ON CONFLICT (device_id, recorded_at) DO NOTHING
       RETURNING id`,
      [
        deviceId,
        readings.map((r) => r.t),
        readings.map((r) => r.raw),
        readings.map((r) => r.pct ?? rawToPercent(r.raw, s.sensor_dry_raw, s.sensor_wet_raw)),
        readings.map((r) => r.tank_ok),
      ],
    );
    return { received: readings.length, saved: rows.length };
  }

  async saveEvents(deviceId: number, events: EventDto[]) {
    let saved = 0;
    for (const e of events) if (await this.saveEvent(deviceId, e)) saved++;
    return { received: events.length, saved };
  }

  private async saveEvent(deviceId: number, e: EventDto): Promise<boolean> {
    const s = await this.settings.get(deviceId);
    const flow = e.pump === 'A' ? s.pump_a_flow_ml_s : e.pump === 'B' ? s.pump_b_flow_ml_s : null;
    // No flow sensor: volume = pump run time x measured flow.
    const volume = flow !== null && e.run_s !== undefined ? Math.round(e.run_s * flow * 10) / 10 : null;

    const row = await this.db.one<{ id: number; started_at: Date }>(
      `INSERT INTO events (device_id, type, started_at, ended_at, pump, run_s, volume_ml, trigger, details)
       VALUES ($1, $2, to_timestamp($3), to_timestamp($4), $5, $6, $7, $8, $9)
       ON CONFLICT (device_id, type, started_at) DO NOTHING
       RETURNING id, started_at`,
      [deviceId, e.type, e.start, e.end ?? null, e.pump ?? null, e.run_s ?? null, volume,
       e.trigger ?? null, e.details ? JSON.stringify(e.details) : null],
    );
    if (!row) return false; // duplicate: already saved earlier
    await this.react(deviceId, e, row.id, row.started_at);
    return true;
  }

  /** Follow-up work for some event types. */
  private async react(deviceId: number, e: EventDto, id: number, startedAt: Date) {
    switch (e.type) {
      case 'watering':
        if (e.trigger === 'auto') await this.prediction.recordActualWatering(deviceId, id, startedAt);
        break;
      case 'fertigation':
        await this.settings.checkFertTank(deviceId);
        break;
      case 'tank_low':
        await this.alerts.raise(deviceId, 'tank_low', 'critical', 'Water tank A is low. Watering is paused until it is refilled.');
        break;
      case 'tank_refilled':
        await this.alerts.resolve(deviceId, 'tank_low');
        break;
      case 'sensor_fault':
        await this.alerts.raise(deviceId, 'sensor_fault', 'warning',
          `Moisture sensor reading is out of range (raw ${String(e.details?.raw ?? '?')}). Check the sensor wiring.`);
        break;
      case 'safety_stop':
        await this.alerts.raise(deviceId, 'safety_stop', 'warning',
          `Pumps were stopped for safety: ${String(e.details?.reason ?? 'unknown reason')}.`);
        break;
    }
  }
}
