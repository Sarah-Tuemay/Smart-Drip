import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DbService } from '../db/db.service';

export type Severity = 'info' | 'warning' | 'critical';

@Injectable()
export class AlertsService {
  private readonly log = new Logger('Alerts');
  constructor(private readonly db: DbService) {}

  /** Raises an alert unless the same type is already open (not acknowledged). */
  async raise(deviceId: number, type: string, severity: Severity, message: string) {
    const open = await this.db.one(
      'SELECT id FROM alerts WHERE device_id = $1 AND type = $2 AND acknowledged_at IS NULL',
      [deviceId, type],
    );
    if (open) return;
    await this.db.query(
      'INSERT INTO alerts (device_id, type, severity, message) VALUES ($1, $2, $3, $4)',
      [deviceId, type, severity, message],
    );
    this.log.warn(`[${severity}] ${type}: ${message}`);
  }

  /** Closes open alerts of a type when the problem has gone away. */
  async resolve(deviceId: number, type: string) {
    await this.db.query(
      'UPDATE alerts SET acknowledged_at = now() WHERE device_id = $1 AND type = $2 AND acknowledged_at IS NULL',
      [deviceId, type],
    );
  }

  list(deviceId: number, openOnly: boolean) {
    return this.db.query(
      `SELECT * FROM alerts WHERE device_id = $1 ${openOnly ? 'AND acknowledged_at IS NULL' : ''}
       ORDER BY created_at DESC LIMIT 200`,
      [deviceId],
    );
  }

  acknowledge(deviceId: number, id: number) {
    return this.db.one(
      'UPDATE alerts SET acknowledged_at = now() WHERE id = $1 AND device_id = $2 RETURNING *',
      [id, deviceId],
    );
  }

  /** Every minute: a device silent for 5 minutes is reported offline. */
  @Cron(CronExpression.EVERY_MINUTE)
  async checkOffline() {
    const silent = await this.db.query<{ id: number; name: string }>(
      `SELECT id, name FROM devices
       WHERE last_seen_at IS NOT NULL AND last_seen_at < now() - interval '5 minutes'`,
    );
    for (const d of silent) {
      await this.raise(d.id, 'device_offline', 'warning', `${d.name} has not sent data for over 5 minutes.`);
    }
  }
}
