import { Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../db/db.service';

/**
 * Dashboard -> ESP32 commands. The ESP32 polls for pending commands (it is behind WiFi/NAT,
 * so the server cannot call it directly), runs them and acknowledges them.
 */
@Injectable()
export class CommandsService {
  constructor(private readonly db: DbService) {}

  create(deviceId: number, type: string, payload: unknown = null) {
    return this.db.one(
      'INSERT INTO commands (device_id, type, payload) VALUES ($1, $2, $3) RETURNING *',
      [deviceId, type, payload ? JSON.stringify(payload) : null],
    );
  }

  /** Called by the ESP32. Old commands expire so a pump never starts long after the button was pressed. */
  async takePending(deviceId: number) {
    await this.db.query(
      `UPDATE commands SET status = 'expired'
       WHERE device_id = $1 AND status = 'pending' AND created_at < now() - interval '10 minutes'`,
      [deviceId],
    );
    return this.db.query(
      `UPDATE commands SET status = 'sent', sent_at = now()
       WHERE id IN (SELECT id FROM commands WHERE device_id = $1 AND status = 'pending' ORDER BY id LIMIT 5)
       RETURNING id, type, payload`,
      [deviceId],
    );
  }

  async acknowledge(deviceId: number, id: number, status: 'done' | 'failed', result?: string) {
    const row = await this.db.one(
      `UPDATE commands SET status = $3, done_at = now(), result = $4
       WHERE id = $1 AND device_id = $2 RETURNING id, status`,
      [id, deviceId, status, result ?? null],
    );
    if (!row) throw new NotFoundException('Command not found');
    return row;
  }

  list(deviceId: number) {
    return this.db.query('SELECT * FROM commands WHERE device_id = $1 ORDER BY id DESC LIMIT 50', [deviceId]);
  }
}
