import { Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { UpdateSettingsDto } from '../common/dto';
import { AlertsService } from './alerts.service';

export interface Settings {
  device_id: number;
  sensor_dry_raw: number;
  sensor_wet_raw: number;
  dry_threshold_pct: number;
  wet_threshold_pct: number;
  pulse_s: number;
  soak_s: number;
  max_run_s: number;
  fert_run_s: number;
  rinse_s: number;
  diversion_min: number;
  pump_a_flow_ml_s: number;
  pump_b_flow_ml_s: number;
  fert_tank_capacity_ml: number;
  fert_tank_refilled_at: Date | null;
  roof_area_m2: number;
  ec_limit_ms_cm: number;
  latitude: number;
  longitude: number;
  updated_at: Date;
}

@Injectable()
export class SettingsService {
  constructor(private readonly db: DbService, private readonly alerts: AlertsService) {}

  async get(deviceId: number): Promise<Settings> {
    const s = await this.db.one<Settings>('SELECT * FROM settings WHERE device_id = $1', [deviceId]);
    if (!s) throw new NotFoundException('No settings for this device');
    return s;
  }

  /** Updates only the fields that were sent, then tells the ESP32 to download them again. */
  async update(deviceId: number, dto: UpdateSettingsDto): Promise<Settings> {
    const entries = Object.entries(dto).filter(([, v]) => v !== undefined);
    if (entries.length > 0) {
      const sets = entries.map(([k], i) => `${k} = $${i + 2}`).join(', ');
      await this.db.query(`UPDATE settings SET ${sets}, updated_at = now() WHERE device_id = $1`, [
        deviceId,
        ...entries.map(([, v]) => v),
      ]);
      const pending = await this.db.one(
        `SELECT id FROM commands WHERE device_id = $1 AND type = 'reload_settings' AND status = 'pending'`,
        [deviceId],
      );
      if (!pending) {
        await this.db.query(`INSERT INTO commands (device_id, type) VALUES ($1, 'reload_settings')`, [deviceId]);
      }
    }
    return this.get(deviceId);
  }

  /** The compact settings the firmware needs. Keep the field names in sync with firmware/src/net.cpp. */
  async forDevice(deviceId: number) {
    const s = await this.get(deviceId);
    return {
      dry_raw: s.sensor_dry_raw,
      wet_raw: s.sensor_wet_raw,
      dry_pct: s.dry_threshold_pct,
      wet_pct: s.wet_threshold_pct,
      pulse_s: s.pulse_s,
      soak_s: s.soak_s,
      max_run_s: s.max_run_s,
      fert_run_s: s.fert_run_s,
      rinse_s: s.rinse_s,
      diversion_min: s.diversion_min,
    };
  }

  /** Fertilizer left in tank B, estimated from Pump B run time since the last refill. */
  async fertTank(deviceId: number) {
    const s = await this.get(deviceId);
    const used = await this.db.one<{ ml: number }>(
      `SELECT COALESCE(SUM(volume_ml), 0)::float AS ml FROM events
       WHERE device_id = $1 AND pump = 'B' AND ($2::timestamptz IS NULL OR started_at >= $2)`,
      [deviceId, s.fert_tank_refilled_at],
    );
    const left = Math.max(0, s.fert_tank_capacity_ml - (used?.ml ?? 0));
    return {
      capacity_ml: s.fert_tank_capacity_ml,
      used_ml: Math.round(used?.ml ?? 0),
      left_ml: Math.round(left),
      left_pct: Math.round((left / s.fert_tank_capacity_ml) * 100),
      refilled_at: s.fert_tank_refilled_at,
    };
  }

  async checkFertTank(deviceId: number) {
    const tank = await this.fertTank(deviceId);
    if (tank.left_pct < 20) {
      await this.alerts.raise(deviceId, 'fert_low', 'warning',
        `Fertilizer tank is about ${tank.left_pct}% full (${tank.left_ml} mL left). Refill it soon.`);
    }
    return tank;
  }

  async markFertRefilled(deviceId: number) {
    await this.db.query('UPDATE settings SET fert_tank_refilled_at = now() WHERE device_id = $1', [deviceId]);
    await this.alerts.resolve(deviceId, 'fert_low');
    return this.fertTank(deviceId);
  }
}
