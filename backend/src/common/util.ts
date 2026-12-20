import { createHash } from 'crypto';
import { BadRequestException } from '@nestjs/common';

export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

export const TIMEZONE = () => process.env.TIMEZONE ?? 'Africa/Addis_Ababa';

/** Parses an optional ISO date/time query parameter. */
export function parseDate(value: string | undefined, fallback: Date): Date {
  if (!value) return fallback;
  const d = new Date(value);
  if (isNaN(d.getTime())) throw new BadRequestException(`Invalid date: ${value}`);
  return d;
}

/** "5m", "1h", "1d" -> PostgreSQL interval text. */
export function parseBucket(value: string | undefined): string | null {
  if (!value) return null;
  const m = /^(\d{1,3})(m|h|d)$/.exec(value);
  if (!m) throw new BadRequestException('bucket must look like 5m, 1h or 1d');
  const unit = { m: 'minutes', h: 'hours', d: 'days' }[m[2] as 'm' | 'h' | 'd'];
  return `${m[1]} ${unit}`;
}

/** Moisture % from a raw ADC value. Capacitive sensors read HIGH when dry and LOW when wet. */
export function rawToPercent(raw: number, dryRaw: number, wetRaw: number): number {
  if (dryRaw === wetRaw) return 0;
  const pct = ((dryRaw - raw) / (dryRaw - wetRaw)) * 100;
  return Math.round(Math.min(100, Math.max(0, pct)) * 10) / 10;
}

export function toCsv(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return '';
  const cols = Object.keys(rows[0]);
  const cell = (v: unknown) => {
    if (v === null || v === undefined) return '';
    const s = v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\n') + '\n';
}
