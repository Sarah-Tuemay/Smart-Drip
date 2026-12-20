import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsBoolean, IsDateString, IsIn, IsInt, IsNumber, IsObject, IsOptional,
  IsString, Max, MaxLength, Min, ValidateNested,
} from 'class-validator';

export const EVENT_TYPES = [
  'watering', 'fertigation', 'rinse', 'diversion',
  'tank_low', 'tank_refilled', 'sensor_fault', 'safety_stop', 'reboot', 'wifi_reconnect',
] as const;
export const COMMAND_TYPES = ['water_now', 'start_fertigation', 'stop_all', 'reload_settings'] as const;
export const LAB_SOURCES = ['tank_a', 'tank_b', 'drainage', 'filter_out', 'rain'] as const;

// ---------- Sent by the ESP32 ----------

export class ReadingDto {
  /** Unix time in seconds (the ESP32 syncs its clock with NTP). */
  @IsInt() @Min(1_600_000_000) t: number;
  @IsInt() @Min(0) @Max(4095) raw: number;
  @IsOptional() @IsNumber() @Min(0) @Max(100) pct?: number;
  @IsBoolean() tank_ok: boolean;
}

export class ReadingsBatchDto {
  @ValidateNested({ each: true }) @Type(() => ReadingDto)
  @ArrayMinSize(1) @ArrayMaxSize(500)
  readings: ReadingDto[];
}

export class EventDto {
  @IsIn(EVENT_TYPES) type: (typeof EVENT_TYPES)[number];
  @IsInt() @Min(1_600_000_000) start: number;
  @IsOptional() @IsInt() @Min(1_600_000_000) end?: number;
  @IsOptional() @IsIn(['A', 'B']) pump?: 'A' | 'B';
  @IsOptional() @IsNumber() @Min(0) @Max(3600) run_s?: number;
  @IsOptional() @IsIn(['auto', 'manual', 'schedule']) trigger?: string;
  @IsOptional() @IsObject() details?: Record<string, unknown>;
}

export class EventsBatchDto {
  @ValidateNested({ each: true }) @Type(() => EventDto)
  @ArrayMinSize(1) @ArrayMaxSize(100)
  events: EventDto[];
}

export class CommandAckDto {
  @IsIn(['done', 'failed']) status: 'done' | 'failed';
  @IsOptional() @IsString() @MaxLength(200) result?: string;
}

// ---------- Sent by the dashboard ----------

export class CreateCommandDto {
  @IsIn(['water_now', 'start_fertigation', 'stop_all']) type: 'water_now' | 'start_fertigation' | 'stop_all';
}

export class UpdateSettingsDto {
  @IsOptional() @IsInt() @Min(0) @Max(4095) sensor_dry_raw?: number;
  @IsOptional() @IsInt() @Min(0) @Max(4095) sensor_wet_raw?: number;
  @IsOptional() @IsNumber() @Min(5) @Max(90) dry_threshold_pct?: number;
  @IsOptional() @IsNumber() @Min(10) @Max(100) wet_threshold_pct?: number;
  @IsOptional() @IsInt() @Min(1) @Max(120) pulse_s?: number;
  @IsOptional() @IsInt() @Min(0) @Max(1800) soak_s?: number;
  @IsOptional() @IsInt() @Min(5) @Max(900) max_run_s?: number;
  @IsOptional() @IsInt() @Min(1) @Max(120) fert_run_s?: number; // firmware hard limit is 125 s per pump run
  @IsOptional() @IsInt() @Min(1) @Max(120) rinse_s?: number;
  @IsOptional() @IsInt() @Min(0) @Max(600) diversion_min?: number;
  @IsOptional() @IsNumber() @Min(0.1) @Max(500) pump_a_flow_ml_s?: number;
  @IsOptional() @IsNumber() @Min(0.1) @Max(500) pump_b_flow_ml_s?: number;
  @IsOptional() @IsNumber() @Min(100) @Max(100000) fert_tank_capacity_ml?: number;
  @IsOptional() @IsNumber() @Min(0.01) @Max(100) roof_area_m2?: number;
  @IsOptional() @IsNumber() @Min(0.1) @Max(20) ec_limit_ms_cm?: number;
  @IsOptional() @IsNumber() @Min(-90) @Max(90) latitude?: number;
  @IsOptional() @IsNumber() @Min(-180) @Max(180) longitude?: number;
}

export class WaterBalanceDto {
  @IsDateString() day: string;
  @IsOptional() @IsNumber() @Min(0) drained_ml?: number;
  @IsOptional() @IsNumber() @Min(0) diverted_ml?: number;
  @IsOptional() @IsNumber() @Min(0) recovered_ml?: number;
  @IsOptional() @IsNumber() @Min(0) rain_harvest_ml?: number;
  @IsOptional() @IsNumber() @Min(0) control_planter_ml?: number;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class LabTestDto {
  @IsDateString() sampled_on: string;
  @IsIn(LAB_SOURCES) source: (typeof LAB_SOURCES)[number];
  @IsOptional() @IsNumber() @Min(0) @Max(50) ec_ms_cm?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(14) ph?: number;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}
