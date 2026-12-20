import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Req, UseGuards } from '@nestjs/common';
import { CommandAckDto, EventsBatchDto, ReadingsBatchDto } from '../common/dto';
import { DeviceKeyGuard } from '../common/guards';
import { CommandsService } from '../services/commands.service';
import { SettingsService } from '../services/settings.service';
import { TelemetryService } from '../services/telemetry.service';

/** Endpoints called by the ESP32 (and by the simulator). Every request needs the X-Device-Key header. */
@Controller('device')
@UseGuards(DeviceKeyGuard)
export class DeviceController {
  constructor(
    private readonly telemetry: TelemetryService,
    private readonly commands: CommandsService,
    private readonly settings: SettingsService,
  ) {}

  @Post('readings')
  @HttpCode(200)
  readings(@Req() req: any, @Body() body: ReadingsBatchDto) {
    return this.telemetry.saveReadings(req.deviceId, body.readings);
  }

  @Post('events')
  @HttpCode(200)
  events(@Req() req: any, @Body() body: EventsBatchDto) {
    return this.telemetry.saveEvents(req.deviceId, body.events);
  }

  @Get('commands')
  async pending(@Req() req: any) {
    return { commands: await this.commands.takePending(req.deviceId) };
  }

  @Post('commands/:id/ack')
  @HttpCode(200)
  ack(@Req() req: any, @Param('id', ParseIntPipe) id: number, @Body() body: CommandAckDto) {
    return this.commands.acknowledge(req.deviceId, id, body.status, body.result);
  }

  @Get('settings')
  deviceSettings(@Req() req: any) {
    return this.settings.forDevice(req.deviceId);
  }
}
