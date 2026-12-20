import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DbService } from '../db/db.service';
import { TIMEZONE } from '../common/util';
import { SettingsService } from './settings.service';
import { WeatherService } from './weather.service';
import { et0Factor, fitLine, hoursUntilDry, rainIntoTankLitres } from './prediction.math';

const SETTLE_MIN = 10;       // ignore readings for 10 min after watering (water still spreading)
const MIN_POINTS = 6;
const MIN_SPAN_H = 1;
const MIN_RATE = 0.05;       // % per hour; slower than this counts as "not drying"

@Injectable()
export class PredictionService {
  private readonly log = new Logger('Prediction');

  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
    private readonly weather: WeatherService,
  ) {}

  @Cron(CronExpression.EVERY_30_MINUTES)
  async runAll() {
    const devices = await this.db.query<{ id: number }>('SELECT id FROM devices');
    for (const d of devices) {
      try {
        await this.run(d.id);
      } catch (err) {
        this.log.error(`Prediction failed for device ${d.id}: ${err.message}`);
      }
    }
  }

  /**
   * 1. Take moisture readings since the last watering.
   * 2. Fit a straight line: its slope is the drying rate (% per hour).
   * 3. Step forward in time, adjusting the rate each day by the forecast ET0, until the dry threshold.
   * 4. Estimate rain into the tank for the next 24 h (rain mm x roof m²).
   */
  async run(deviceId: number) {
    const s = await this.settings.get(deviceId);
    const now = new Date();

    const last = await this.db.one<{ t: Date }>(
      `SELECT COALESCE(ended_at, started_at) AS t FROM events
       WHERE device_id = $1 AND type IN ('watering', 'rinse') ORDER BY started_at DESC LIMIT 1`,
      [deviceId],
    );
    const dayAgo = new Date(now.getTime() - 24 * 3600e3);
    let since = last ? new Date(last.t.getTime() + SETTLE_MIN * 60e3) : dayAgo;
    if (since < dayAgo) since = dayAgo;

    const rows = await this.db.query<{ t: Date; pct: number }>(
      `SELECT recorded_at AS t, moisture_pct AS pct FROM readings
       WHERE device_id = $1 AND recorded_at >= $2 ORDER BY recorded_at`,
      [deviceId, since],
    );
    if (rows.length < MIN_POINTS) return { status: 'not_enough_data', points: rows.length };
    const t0 = rows[0].t.getTime();
    const points = rows.map((r) => ({ hours: (r.t.getTime() - t0) / 3600e3, pct: r.pct }));
    if (points[points.length - 1].hours < MIN_SPAN_H) return { status: 'not_enough_data', points: rows.length };

    const fit = fitLine(points)!;
    const rate = -fit.slope;
    if (rate < MIN_RATE) return { status: 'not_drying', rate_pct_per_h: rate };

    // Average of the last 3 readings, so one noisy reading does not move the prediction.
    const lastThree = rows.slice(-3);
    const currentPct = lastThree.reduce((a, r) => a + r.pct, 0) / lastThree.length;

    const days = await this.weather.forecast(s.latitude, s.longitude);
    const byDate = new Map(days.map((d) => [d.date, d]));
    const today = localDate(now);
    const et0Today = byDate.get(today)?.et0_mm ?? undefined;
    const factorAt = (h: number) =>
      et0Factor(byDate.get(localDate(new Date(now.getTime() + h * 3600e3)))?.et0_mm ?? undefined, et0Today);

    const result = hoursUntilDry(currentPct, s.dry_threshold_pct, rate, factorAt);
    if (!result) return { status: 'beyond_72h', rate_pct_per_h: rate };

    const rain24 = rainNext24h(now, byDate.get(today)?.rain_mm, byDate.get(localDate(new Date(now.getTime() + 24 * 3600e3)))?.rain_mm);
    const predictedAt = new Date(now.getTime() + result.hours * 3600e3);

    const row = await this.db.one(
      `INSERT INTO predictions (device_id, drying_rate_pct_per_h, forecast_adjustment, predicted_watering_at,
                                expected_rain_into_tank_l)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [deviceId, round(rate, 3), round(result.avgFactor, 3), predictedAt,
       rain24 === null ? null : rainIntoTankLitres(rain24, s.roof_area_m2)],
    );
    return { status: 'ok', ...row, current_pct: round(currentPct, 1), points: rows.length, r2: round(fit.r2, 3) };
  }

  /**
   * When an automatic watering really happens, every prediction made since the previous watering is
   * marked with its error (minutes; positive = watering came later than predicted).
   */
  async recordActualWatering(deviceId: number, eventId: number, startedAt: Date) {
    await this.db.query(
      `UPDATE predictions
       SET actual_watering_event_id = $2,
           error_min = ROUND((EXTRACT(EPOCH FROM ($3::timestamptz - predicted_watering_at)) / 60)::numeric, 1)
       WHERE device_id = $1 AND actual_watering_event_id IS NULL
         AND made_at < $3 AND made_at > $3::timestamptz - interval '72 hours'`,
      [deviceId, eventId, startedAt],
    );
  }

  latest(deviceId: number) {
    return this.db.one('SELECT * FROM predictions WHERE device_id = $1 ORDER BY made_at DESC LIMIT 1', [deviceId]);
  }

  list(deviceId: number, from: Date, to: Date) {
    return this.db.query(
      `SELECT * FROM predictions WHERE device_id = $1 AND made_at BETWEEN $2 AND $3 ORDER BY made_at`,
      [deviceId, from, to],
    );
  }

  /** Mean absolute error, grouped by how far ahead the prediction was made. For the report. */
  accuracy(deviceId: number) {
    return this.db.query(
      `WITH p AS (
         SELECT ABS(p.error_min) AS abs_err, EXTRACT(EPOCH FROM (e.started_at - p.made_at)) / 3600 AS lead_h
         FROM predictions p JOIN events e ON e.id = p.actual_watering_event_id
         WHERE p.device_id = $1 AND p.error_min IS NOT NULL
       )
       SELECT CASE WHEN lead_h < 3 THEN '0-3 h ahead' WHEN lead_h < 12 THEN '3-12 h ahead' ELSE '12 h+ ahead' END AS lead,
              COUNT(*)::int AS predictions,
              ROUND(AVG(abs_err)::numeric, 1)::float AS mean_abs_error_min
       FROM p GROUP BY 1 ORDER BY MIN(lead_h)`,
      [deviceId],
    );
  }
}

function localDate(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE() }).format(d); // YYYY-MM-DD
}

/** Rain expected in the next 24 h: the rest of today plus the matching part of tomorrow. */
function rainNext24h(now: Date, todayMm: number | null | undefined, tomorrowMm: number | null | undefined): number | null {
  if (todayMm == null && tomorrowMm == null) return null;
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: TIMEZONE(), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .format(now).split(':').map(Number);
  const elapsed = (parts[0] + parts[1] / 60) / 24;
  return (todayMm ?? 0) * (1 - elapsed) + (tomorrowMm ?? 0) * elapsed;
}

const round = (x: number, dp: number) => Math.round(x * 10 ** dp) / 10 ** dp;
