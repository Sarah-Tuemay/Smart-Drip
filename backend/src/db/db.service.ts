import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { Pool, QueryResultRow, types } from 'pg';
import { sha256 } from '../common/util';

// Return BIGINT ids and NUMERIC values as JS numbers (our values are far below 2^53).
types.setTypeParser(20, (v) => parseInt(v, 10));
types.setTypeParser(1700, (v) => parseFloat(v));
types.setTypeParser(1082, (v) => v); // DATE stays 'YYYY-MM-DD' (no timezone shift)

/**
 * Thin wrapper around a PostgreSQL connection pool.
 * We use plain SQL (no ORM) so the code matches database/schema.sql exactly.
 */
@Injectable()
export class DbService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Database');
  private readonly pool = new Pool({
    connectionString: process.env.DATABASE_URL ?? 'postgres://smartdrip:smartdrip@localhost:5432/smartdrip',
  });

  async query<T extends QueryResultRow = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    const res = await this.pool.query<T>(sql, params);
    return res.rows;
  }

  async one<T extends QueryResultRow = any>(sql: string, params: unknown[] = []): Promise<T | null> {
    const rows = await this.query<T>(sql, params);
    return rows[0] ?? null;
  }

  async onModuleInit() {
    await this.runSchema();
    await this.seed();
  }

  async onModuleDestroy() {
    await this.pool.end();
  }

  /** Runs database/schema.sql. It only uses CREATE ... IF NOT EXISTS, so it is safe on every start. */
  private async runSchema() {
    const candidates = [
      process.env.SCHEMA_PATH,
      join(__dirname, '..', '..', '..', 'database', 'schema.sql'), // backend/dist/db -> project root
      join(process.cwd(), '..', 'database', 'schema.sql'),
    ].filter((p): p is string => !!p);
    const path = candidates.find((p) => existsSync(p));
    if (!path) throw new Error('database/schema.sql not found. Set SCHEMA_PATH in .env.');
    await this.pool.query(readFileSync(path, 'utf8'));
    this.log.log(`Schema checked (${path})`);
  }

  /** First run only: create the device and its default settings from .env. */
  private async seed() {
    const existing = await this.one('SELECT id FROM devices LIMIT 1');
    if (existing) return;
    const key = process.env.DEVICE_KEY ?? 'change-me-device-key';
    const env = (name: string, fallback: number) => Number(process.env[name] ?? fallback);
    const device = await this.one<{ id: number }>(
      'INSERT INTO devices (name, api_key_hash) VALUES ($1, $2) RETURNING id',
      [process.env.DEVICE_NAME ?? 'SmartDrip greenhouse 1', sha256(key)],
    );
    await this.query(
      `INSERT INTO settings (device_id, sensor_dry_raw, sensor_wet_raw, pump_a_flow_ml_s, pump_b_flow_ml_s,
                             roof_area_m2, latitude, longitude, fert_tank_refilled_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())`,
      [
        device!.id,
        env('SENSOR_DRY_RAW', 2800),
        env('SENSOR_WET_RAW', 1200),
        env('PUMP_A_FLOW_ML_S', 20),
        env('PUMP_B_FLOW_ML_S', 20),
        env('ROOF_AREA_M2', 0.5),
        env('LATITUDE', 8.885),
        env('LONGITUDE', 38.809),
      ],
    );
    this.log.log(`Created device ${device!.id} with default settings`);
  }
}
