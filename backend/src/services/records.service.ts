import { BadRequestException, Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { LabTestDto, WaterBalanceDto } from '../common/dto';
import { TIMEZONE, toCsv } from '../common/util';
import { AlertsService } from './alerts.service';
import { SettingsService } from './settings.service';

/** Manual records (water balance, lab tests), history queries and CSV export. */
@Injectable()
export class RecordsService {
  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
    private readonly alerts: AlertsService,
  ) {}

  readings(deviceId: number, from: Date, to: Date, bucket: string | null) {
    if (!bucket) {
      return this.db.query(
        `SELECT recorded_at AS t, moisture_pct AS pct, moisture_raw AS raw, water_tank_ok AS tank_ok
         FROM readings WHERE device_id = $1 AND recorded_at BETWEEN $2 AND $3 ORDER BY recorded_at LIMIT 5000`,
        [deviceId, from, to],
      );
    }
    return this.db.query(
      `SELECT date_bin($4::interval, recorded_at, TIMESTAMPTZ '2020-01-01') AS t,
              ROUND(AVG(moisture_pct)::numeric, 1)::float AS pct,
              ROUND(AVG(moisture_raw))::int AS raw,
              BOOL_AND(water_tank_ok) AS tank_ok
       FROM readings WHERE device_id = $1 AND recorded_at BETWEEN $2 AND $3
       GROUP BY 1 ORDER BY 1 LIMIT 5000`,
      [deviceId, from, to, bucket],
    );
  }

  events(deviceId: number, from: Date, to: Date, type?: string) {
    return this.db.query(
      `SELECT * FROM events WHERE device_id = $1 AND started_at BETWEEN $2 AND $3
         AND ($4::text IS NULL OR type::text = $4)
       ORDER BY started_at DESC LIMIT 500`,
      [deviceId, from, to, type ?? null],
    );
  }

  /** Daily totals: pumped volumes come from events, the rest is measured by hand. */
  waterBalance(deviceId: number, from: string, to: string) {
    return this.db.query(
      `WITH days AS (SELECT generate_series($2::date, $3::date, interval '1 day')::date AS day),
       pumped AS (
         SELECT (started_at AT TIME ZONE $4)::date AS day,
                SUM(volume_ml) FILTER (WHERE pump = 'A') AS delivered_ml,
                SUM(volume_ml) FILTER (WHERE pump = 'B') AS fertilizer_ml
         FROM events WHERE device_id = $1 GROUP BY 1
       )
       SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
              COALESCE(p.delivered_ml, 0)::float AS delivered_ml,
              COALESCE(p.fertilizer_ml, 0)::float AS fertilizer_ml,
              w.drained_ml, w.diverted_ml, w.recovered_ml, w.rain_harvest_ml, w.control_planter_ml, w.notes
       FROM days d
       LEFT JOIN pumped p ON p.day = d.day
       LEFT JOIN water_balance_daily w ON w.device_id = $1 AND w.day = d.day
       ORDER BY d.day`,
      [deviceId, from, to, TIMEZONE()],
    );
  }

  async saveWaterBalance(deviceId: number, dto: WaterBalanceDto) {
    await this.db.query(
      `INSERT INTO water_balance_daily (device_id, day, drained_ml, diverted_ml, recovered_ml, rain_harvest_ml,
                                        control_planter_ml, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (device_id, day) DO UPDATE SET
         drained_ml = COALESCE(EXCLUDED.drained_ml, water_balance_daily.drained_ml),
         diverted_ml = COALESCE(EXCLUDED.diverted_ml, water_balance_daily.diverted_ml),
         recovered_ml = COALESCE(EXCLUDED.recovered_ml, water_balance_daily.recovered_ml),
         rain_harvest_ml = COALESCE(EXCLUDED.rain_harvest_ml, water_balance_daily.rain_harvest_ml),
         control_planter_ml = COALESCE(EXCLUDED.control_planter_ml, water_balance_daily.control_planter_ml),
         notes = COALESCE(EXCLUDED.notes, water_balance_daily.notes)`,
      [deviceId, dto.day, dto.drained_ml ?? null, dto.diverted_ml ?? null, dto.recovered_ml ?? null,
       dto.rain_harvest_ml ?? null, dto.control_planter_ml ?? null, dto.notes ?? null],
    );
    const day = dto.day.slice(0, 10);
    return (await this.waterBalance(deviceId, day, day))[0];
  }

  labTests() {
    return this.db.query('SELECT * FROM lab_tests ORDER BY sampled_on DESC, id DESC LIMIT 200');
  }

  async saveLabTest(deviceId: number, dto: LabTestDto) {
    const row = await this.db.one(
      `INSERT INTO lab_tests (sampled_on, source, ec_ms_cm, ph, notes) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [dto.sampled_on, dto.source, dto.ec_ms_cm ?? null, dto.ph ?? null, dto.notes ?? null],
    );
    const s = await this.settings.get(deviceId);
    if (dto.ec_ms_cm !== undefined && dto.ec_ms_cm > s.ec_limit_ms_cm) {
      await this.alerts.raise(deviceId, 'salt_high', 'warning',
        `Salt level in ${dto.source} is ${dto.ec_ms_cm} mS/cm (limit ${s.ec_limit_ms_cm}). Flush with clean water.`);
    }
    return row;
  }

  private static readonly EXPORTS: Record<string, string> = {
    readings: 'recorded_at', events: 'started_at', predictions: 'made_at', alerts: 'created_at',
    commands: 'created_at', water_balance_daily: 'day', lab_tests: 'sampled_on',
  };

  async exportCsv(table: string, from: Date, to: Date): Promise<string> {
    const col = RecordsService.EXPORTS[table];
    if (!col) throw new BadRequestException(`Can export: ${Object.keys(RecordsService.EXPORTS).join(', ')}`);
    // Table and column names come from the fixed list above, never from user input.
    const rows = await this.db.query(`SELECT * FROM ${table} WHERE ${col} BETWEEN $1 AND $2 ORDER BY ${col}`, [from, to]);
    return toCsv(rows);
  }
}
