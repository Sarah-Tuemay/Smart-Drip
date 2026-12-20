import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { AlertsService } from '../services/alerts.service';
import { sha256 } from './util';

/** Checks the X-Device-Key header sent by the ESP32 and attaches req.deviceId. */
@Injectable()
export class DeviceKeyGuard implements CanActivate {
  constructor(private readonly db: DbService, private readonly alerts: AlertsService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const key = req.headers['x-device-key'];
    if (typeof key !== 'string' || key.length === 0) throw new UnauthorizedException('Missing X-Device-Key');
    const device = await this.db.one<{ id: number }>(
      'UPDATE devices SET last_seen_at = now() WHERE api_key_hash = $1 RETURNING id',
      [sha256(key)],
    );
    if (!device) throw new UnauthorizedException('Unknown device key');
    req.deviceId = device.id;
    await this.alerts.resolve(device.id, 'device_offline'); // it is talking to us again
    return true;
  }
}

/** Optional protection for the dashboard API: only active when DASHBOARD_TOKEN is set. */
@Injectable()
export class DashboardGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const token = process.env.DASHBOARD_TOKEN;
    if (!token) return true;
    const header = ctx.switchToHttp().getRequest().headers['authorization'];
    if (header === `Bearer ${token}`) return true;
    throw new UnauthorizedException('Invalid dashboard token');
  }
}
