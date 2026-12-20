import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { DbService } from './db/db.service';
import { DeviceKeyGuard, DashboardGuard } from './common/guards';
import { AlertsService } from './services/alerts.service';
import { CommandsService } from './services/commands.service';
import { PredictionService } from './services/prediction.service';
import { RecordsService } from './services/records.service';
import { SettingsService } from './services/settings.service';
import { TelemetryService } from './services/telemetry.service';
import { WeatherService } from './services/weather.service';
import { DeviceController } from './controllers/device.controller';
import { DashboardController } from './controllers/dashboard.controller';

@Global()
@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true }), ScheduleModule.forRoot()],
  controllers: [DeviceController, DashboardController],
  providers: [
    DbService, AlertsService, SettingsService, CommandsService, WeatherService,
    PredictionService, TelemetryService, RecordsService, DeviceKeyGuard, DashboardGuard,
  ],
})
export class AppModule {}
