import {
  Body, Controller, Get, Header, Param, ParseIntPipe, Patch, Post, Put, Query, UseGuards,
} from '@nestjs/common';
import { DbService } from '../db/db.service';
import { CreateCommandDto, LabTestDto, UpdateSettingsDto, WaterBalanceDto } from '../common/dto';
import { DashboardGuard } from '../common/guards';
import { parseBucket, parseDate, TIMEZONE } from '../common/util';
import { AlertsService } from '../services/alerts.service';
import { CommandsService } from '../services/commands.service';
import { PredictionService } from '../services/prediction.service';
import { RecordsService } from '../services/records.service';
import { SettingsService } from '../services/settings.service';

const HOUR = 3600e3;

/**
 * Endpoints used by the React dashboard. The prototype has one device, so `?device=` is optional
 * and defaults to the first device.
 */
@Controller()
@UseGuards(DashboardGuard)
export class DashboardController {
  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
    private readonly commands: CommandsService,
    private readonly alerts: AlertsService,
    private readonly prediction: PredictionService,
    private readonly records: RecordsService,
  ) {}

  private async deviceId(device?: string): Promise<number> {
    if (device) return Number(device);
    const d = await this.db.one<{ id: number }>('SELECT id FROM devices ORDER BY id LIMIT 1');
    return d!.id;
  }

  @Get('health')
  health() {
    return { ok: true, time: new Date().toISOString() };
  }

  /** Everything the overview page needs in one request. */
  @Get('status')
  async status(@Query('device') device?: string) {
    const id = await this.deviceId(device);
    const [dev, reading, lastEvent, waterToday, diversion, openAlerts, prediction, fertTank, s] = await Promise.all([
      this.db.one('SELECT id, name, last_seen_at FROM devices WHERE id = $1', [id]),
      this.db.one(
        `SELECT recorded_at AS t, moisture_pct AS pct, moisture_raw AS raw, water_tank_ok AS tank_ok
         FROM readings WHERE device_id = $1 ORDER BY recorded_at DESC LIMIT 1`, [id]),
      this.db.one('SELECT * FROM events WHERE device_id = $1 ORDER BY started_at DESC LIMIT 1', [id]),
      this.db.one(
        `SELECT COALESCE(SUM(volume_ml) FILTER (WHERE pump = 'A'), 0)::float AS water_ml,
                COALESCE(SUM(volume_ml) FILTER (WHERE pump = 'B'), 0)::float AS fertilizer_ml
         FROM events WHERE device_id = $1
           AND (started_at AT TIME ZONE $2)::date = (now() AT TIME ZONE $2)::date`, [id, TIMEZONE()]),
      this.db.one(
        `SELECT started_at, ended_at FROM events WHERE device_id = $1 AND type = 'diversion'
           AND ended_at > now() ORDER BY started_at DESC LIMIT 1`, [id]),
      this.db.one<{ n: number }>('SELECT COUNT(*)::int AS n FROM alerts WHERE device_id = $1 AND acknowledged_at IS NULL', [id]),
      this.prediction.latest(id),
      this.settings.fertTank(id),
      this.settings.get(id),
    ]);
    const lastSeen = dev?.last_seen_at ? new Date(dev.last_seen_at).getTime() : 0;
    // A prediction made before the latest watering or rinse is out of date: the soil was just wetted.
    const lastWet = await this.db.one<{ t: Date }>(
      `SELECT COALESCE(ended_at, started_at) AS t FROM events
       WHERE device_id = $1 AND type IN ('watering', 'rinse') ORDER BY started_at DESC LIMIT 1`, [id]);
    const currentPrediction = prediction && (!lastWet || new Date(prediction.made_at) > lastWet.t) ? prediction : null;
    return {
      device: { ...dev, online: Date.now() - lastSeen < 3 * 60e3 },
      reading,
      thresholds: { dry_pct: s.dry_threshold_pct, wet_pct: s.wet_threshold_pct },
      water_tank_ok: reading?.tank_ok ?? null,
      fert_tank: fertTank,
      today: waterToday,
      diversion_until: diversion?.ended_at ?? null,
      last_event: lastEvent,
      open_alerts: openAlerts?.n ?? 0,
      prediction: currentPrediction,
    };
  }

  @Get('readings')
  async readings(@Query() q: Record<string, string>) {
    const to = parseDate(q.to, new Date());
    const from = parseDate(q.from, new Date(to.getTime() - 24 * HOUR));
    // Long ranges are averaged automatically so the graph stays fast.
    const auto = to.getTime() - from.getTime() > 2 * 24 * HOUR ? '1 hours' : null;
    return this.records.readings(await this.deviceId(q.device), from, to, parseBucket(q.bucket) ?? auto);
  }

  @Get('events')
  async events(@Query() q: Record<string, string>) {
    const to = parseDate(q.to, new Date());
    const from = parseDate(q.from, new Date(to.getTime() - 7 * 24 * HOUR));
    return this.records.events(await this.deviceId(q.device), from, to, q.type);
  }

  @Get('commands')
  async listCommands(@Query('device') device?: string) {
    return this.commands.list(await this.deviceId(device));
  }

  @Post('commands')
  async createCommand(@Body() body: CreateCommandDto, @Query('device') device?: string) {
    return this.commands.create(await this.deviceId(device), body.type);
  }

  @Get('settings')
  async getSettings(@Query('device') device?: string) {
    return this.settings.get(await this.deviceId(device));
  }

  @Put('settings')
  async putSettings(@Body() body: UpdateSettingsDto, @Query('device') device?: string) {
    return this.settings.update(await this.deviceId(device), body);
  }

  @Post('tank-b/refilled')
  async fertRefilled(@Query('device') device?: string) {
    return this.settings.markFertRefilled(await this.deviceId(device));
  }

  @Get('predictions/latest')
  async latestPrediction(@Query('device') device?: string) {
    return this.prediction.latest(await this.deviceId(device));
  }

  @Get('predictions/accuracy')
  async accuracy(@Query('device') device?: string) {
    return this.prediction.accuracy(await this.deviceId(device));
  }

  @Get('predictions')
  async predictions(@Query() q: Record<string, string>) {
    const to = parseDate(q.to, new Date());
    const from = parseDate(q.from, new Date(to.getTime() - 7 * 24 * HOUR));
    return this.prediction.list(await this.deviceId(q.device), from, to);
  }

  /** Run the prediction now instead of waiting for the 30-minute schedule (useful in the demo). */
  @Post('predictions/run')
  async runPrediction(@Query('device') device?: string) {
    return this.prediction.run(await this.deviceId(device));
  }

  @Get('alerts')
  async listAlerts(@Query('open') open?: string, @Query('device') device?: string) {
    return this.alerts.list(await this.deviceId(device), open === 'true');
  }

  @Patch('alerts/:id/ack')
  async ackAlert(@Param('id', ParseIntPipe) id: number, @Query('device') device?: string) {
    return this.alerts.acknowledge(await this.deviceId(device), id);
  }

  @Get('water-balance')
  async waterBalance(@Query() q: Record<string, string>) {
    const today = new Date().toISOString().slice(0, 10);
    const to = q.to ?? today;
    const from = q.from ?? new Date(Date.now() - 13 * 24 * HOUR).toISOString().slice(0, 10);
    parseDate(from, new Date());
    parseDate(to, new Date());
    return this.records.waterBalance(await this.deviceId(q.device), from, to);
  }

  @Post('water-balance')
  async saveWaterBalance(@Body() body: WaterBalanceDto, @Query('device') device?: string) {
    return this.records.saveWaterBalance(await this.deviceId(device), body);
  }

  @Get('lab-tests')
  labTests() {
    return this.records.labTests();
  }

  @Post('lab-tests')
  async saveLabTest(@Body() body: LabTestDto, @Query('device') device?: string) {
    return this.records.saveLabTest(await this.deviceId(device), body);
  }

  @Get('export/:table.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  exportCsv(@Param('table') table: string, @Query() q: Record<string, string>) {
    return this.records.exportCsv(table, parseDate(q.from, new Date(0)), parseDate(q.to, new Date()));
  }
}
