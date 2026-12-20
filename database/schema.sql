-- SmartDrip database schema (PostgreSQL 14+)
-- Safe to run more than once: the backend runs it automatically at start-up.
-- One device for the prototype, but every table keeps device_id so more planters can be added later.

CREATE TABLE IF NOT EXISTS devices (
    id              SERIAL PRIMARY KEY,
    name            TEXT NOT NULL,
    api_key_hash    TEXT NOT NULL,              -- the ESP32 sends the key in a header; store only the hash
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at    TIMESTAMPTZ                 -- updated on every request; used for the "device offline" alert
);

-- Calibration and control settings. The ESP32 downloads these, so thresholds can change without re-flashing.
CREATE TABLE IF NOT EXISTS settings (
    device_id               INT PRIMARY KEY REFERENCES devices(id),
    sensor_dry_raw          INT  NOT NULL,      -- raw ADC reading in dry soil
    sensor_wet_raw          INT  NOT NULL,      -- raw ADC reading in saturated soil
    dry_threshold_pct       REAL NOT NULL DEFAULT 35,   -- start watering below this
    wet_threshold_pct       REAL NOT NULL DEFAULT 60,   -- stop watering above this
    pulse_s                 INT  NOT NULL DEFAULT 10,   -- pump on-time per pulse
    soak_s                  INT  NOT NULL DEFAULT 60,   -- wait between pulses
    max_run_s               INT  NOT NULL DEFAULT 120,  -- safety limit per watering
    fert_run_s              INT  NOT NULL DEFAULT 15,   -- Pump B time per fertigation
    rinse_s                 INT  NOT NULL DEFAULT 10,   -- Pump A rinse after fertigation
    diversion_min           INT  NOT NULL DEFAULT 60,   -- drainage diverted after feeding
    pump_a_flow_ml_s        REAL NOT NULL,              -- measured by the mechanical team
    pump_b_flow_ml_s        REAL NOT NULL,
    fert_tank_capacity_ml   REAL NOT NULL DEFAULT 5000,
    fert_tank_refilled_at   TIMESTAMPTZ,                -- reset when someone refills tank B
    roof_area_m2            REAL NOT NULL,              -- for rain-into-tank estimate
    ec_limit_ms_cm          REAL NOT NULL DEFAULT 2.5,  -- salt limit agreed by the chemical and environmental teams
    latitude                REAL NOT NULL,
    longitude               REAL NOT NULL,
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Sensor readings, every 30-60 s. Buffered readings sent after a WiFi drop carry their original time.
CREATE TABLE IF NOT EXISTS readings (
    id              BIGSERIAL PRIMARY KEY,
    device_id       INT NOT NULL REFERENCES devices(id),
    recorded_at     TIMESTAMPTZ NOT NULL,       -- time on the ESP32 (NTP)
    received_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    moisture_raw    INT  NOT NULL,
    moisture_pct    REAL NOT NULL,
    water_tank_ok   BOOLEAN NOT NULL,           -- float switch: false = tank A low
    UNIQUE (device_id, recorded_at)             -- a re-sent batch does not create duplicates
);
CREATE INDEX IF NOT EXISTS idx_readings_device_time ON readings (device_id, recorded_at DESC);

DO $$ BEGIN CREATE TYPE event_type AS ENUM (
    'watering', 'fertigation', 'rinse', 'diversion',
    'tank_low', 'tank_refilled', 'sensor_fault', 'safety_stop', 'reboot', 'wifi_reconnect'
); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Things that happen. Pump events store run time; volume is calculated from the measured flow.
CREATE TABLE IF NOT EXISTS events (
    id              BIGSERIAL PRIMARY KEY,
    device_id       INT NOT NULL REFERENCES devices(id),
    type            event_type NOT NULL,
    started_at      TIMESTAMPTZ NOT NULL,
    ended_at        TIMESTAMPTZ,
    pump            CHAR(1) CHECK (pump IN ('A', 'B')),
    run_s           REAL,                       -- total pump on-time
    volume_ml       REAL,                       -- run_s x flow, filled in by the backend
    trigger         TEXT,                       -- 'auto', 'manual', 'schedule'
    details         JSONB,                      -- e.g. moisture before/after, number of pulses
    UNIQUE (device_id, type, started_at)
);
CREATE INDEX IF NOT EXISTS idx_events_device_time ON events (device_id, started_at DESC);

DO $$ BEGIN CREATE TYPE command_status AS ENUM ('pending', 'sent', 'done', 'failed', 'expired'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Commands from the dashboard. The ESP32 polls for pending ones and acknowledges them.
CREATE TABLE IF NOT EXISTS commands (
    id              BIGSERIAL PRIMARY KEY,
    device_id       INT NOT NULL REFERENCES devices(id),
    type            TEXT NOT NULL CHECK (type IN ('water_now', 'start_fertigation', 'stop_all', 'reload_settings')),
    payload         JSONB,
    status          command_status NOT NULL DEFAULT 'pending',
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    sent_at         TIMESTAMPTZ,
    done_at         TIMESTAMPTZ,
    result          TEXT
);

-- Cached Open-Meteo daily forecast, so we do not call the API on every request.
CREATE TABLE IF NOT EXISTS weather_forecasts (
    id              BIGSERIAL PRIMARY KEY,
    fetched_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    for_date        DATE NOT NULL,
    rain_mm         REAL,
    temp_max_c      REAL,
    et0_mm          REAL,                       -- reference evapotranspiration from Open-Meteo
    UNIQUE (for_date, fetched_at)
);

-- Each prediction is kept so its error can be measured once the real watering happens.
CREATE TABLE IF NOT EXISTS predictions (
    id                          BIGSERIAL PRIMARY KEY,
    device_id                   INT NOT NULL REFERENCES devices(id),
    made_at                     TIMESTAMPTZ NOT NULL DEFAULT now(),
    drying_rate_pct_per_h       REAL NOT NULL,
    forecast_adjustment         REAL NOT NULL DEFAULT 1.0,  -- multiplier from ET0 / temperature
    predicted_watering_at       TIMESTAMPTZ NOT NULL,
    expected_rain_into_tank_l   REAL,                       -- rain_mm x roof_area_m2
    actual_watering_event_id    BIGINT REFERENCES events(id),
    error_min                   REAL                        -- actual minus predicted, in minutes
);

CREATE TABLE IF NOT EXISTS alerts (
    id              BIGSERIAL PRIMARY KEY,
    device_id       INT NOT NULL REFERENCES devices(id),
    type            TEXT NOT NULL,              -- 'tank_low', 'fert_low', 'sensor_fault', 'device_offline', 'salt_high'
    severity        TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
    message         TEXT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    acknowledged_at TIMESTAMPTZ
);

-- Entered by hand from the dashboard (environmental and chemical teams).
CREATE TABLE IF NOT EXISTS water_balance_daily (
    device_id       INT NOT NULL REFERENCES devices(id),
    day             DATE NOT NULL,
    delivered_ml    REAL,                       -- calculated from events
    fertilizer_ml   REAL,                       -- calculated from events
    drained_ml      REAL,                       -- measured
    diverted_ml     REAL,                       -- measured (post-feeding drainage)
    recovered_ml    REAL,                       -- measured, back into tank A
    rain_harvest_ml REAL,                       -- measured
    control_planter_ml REAL,                    -- hand-watered comparison planter
    notes           TEXT,
    PRIMARY KEY (device_id, day)
);

CREATE TABLE IF NOT EXISTS lab_tests (
    id              BIGSERIAL PRIMARY KEY,
    sampled_on      DATE NOT NULL,
    source          TEXT NOT NULL CHECK (source IN ('tank_a', 'tank_b', 'drainage', 'filter_out', 'rain')),
    ec_ms_cm        REAL,                       -- electrical conductivity (salt)
    ph              REAL,
    notes           TEXT
);
