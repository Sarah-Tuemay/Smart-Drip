import { Injectable, Logger } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { TIMEZONE } from '../common/util';

export interface DayForecast {
  date: string; // YYYY-MM-DD
  rain_mm: number | null;
  temp_max_c: number | null;
  et0_mm: number | null;
}

/** Daily forecast from Open-Meteo (free, no API key), cached in weather_forecasts for 3 hours. */
@Injectable()
export class WeatherService {
  private readonly log = new Logger('Weather');
  constructor(private readonly db: DbService) {}

  async forecast(lat: number, lon: number): Promise<DayForecast[]> {
    const fresh = await this.db.one(
      `SELECT 1 FROM weather_forecasts WHERE fetched_at > now() - interval '3 hours' LIMIT 1`,
    );
    if (!fresh) await this.fetch(lat, lon);
    return this.cached();
  }

  private async fetch(lat: number, lon: number) {
    const url =
      'https://api.open-meteo.com/v1/forecast' +
      `?latitude=${lat}&longitude=${lon}` +
      '&daily=precipitation_sum,temperature_2m_max,et0_fao_evapotranspiration' +
      `&timezone=${encodeURIComponent(TIMEZONE())}&past_days=1&forecast_days=4`;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body: any = await res.json();
      const d = body.daily;
      for (let i = 0; i < d.time.length; i++) {
        await this.db.query(
          `INSERT INTO weather_forecasts (for_date, rain_mm, temp_max_c, et0_mm) VALUES ($1, $2, $3, $4)`,
          [d.time[i], d.precipitation_sum[i], d.temperature_2m_max[i], d.et0_fao_evapotranspiration[i]],
        );
      }
      this.log.log(`Forecast updated (${d.time.length} days)`);
    } catch (err) {
      // No internet: predictions still work, just without the weather adjustment.
      this.log.warn(`Could not fetch forecast: ${err.message}. Using cached data if any.`);
    }
  }

  /** Latest stored forecast for each day, from yesterday onwards. */
  private cached(): Promise<DayForecast[]> {
    return this.db.query<DayForecast>(
      `SELECT DISTINCT ON (for_date) to_char(for_date, 'YYYY-MM-DD') AS date, rain_mm, temp_max_c, et0_mm
       FROM weather_forecasts
       WHERE for_date >= (now() AT TIME ZONE $1)::date - 1
       ORDER BY for_date, fetched_at DESC`,
      [TIMEZONE()],
    );
  }
}
