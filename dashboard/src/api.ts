// All calls to the NestJS backend. In development Vite forwards /api to http://localhost:3000.

const TOKEN = import.meta.env.VITE_DASHBOARD_TOKEN as string | undefined;

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
  const res = await fetch(`/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const msg = Array.isArray(data?.message) ? data.message.join(', ') : data?.message ?? res.statusText;
    throw new Error(msg);
  }
  return data as T;
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body),
};

export const exportUrl = (table: string) => `/api/export/${table}.csv`;

// ---------- types (match the backend responses) ----------

export interface Reading { t: string; pct: number; raw: number; tank_ok: boolean }

export interface Event {
  id: number; type: string; started_at: string; ended_at: string | null; pump: 'A' | 'B' | null;
  run_s: number | null; volume_ml: number | null; trigger: string | null; details: Record<string, unknown> | null;
}

export interface Prediction {
  id: number; made_at: string; drying_rate_pct_per_h: number; forecast_adjustment: number;
  predicted_watering_at: string; expected_rain_into_tank_l: number | null; error_min: number | null;
}

export interface Status {
  device: { id: number; name: string; last_seen_at: string | null; online: boolean };
  reading: Reading | null;
  thresholds: { dry_pct: number; wet_pct: number };
  water_tank_ok: boolean | null;
  fert_tank: { capacity_ml: number; used_ml: number; left_ml: number; left_pct: number; refilled_at: string | null };
  today: { water_ml: number; fertilizer_ml: number };
  diversion_until: string | null;
  last_event: Event | null;
  open_alerts: number;
  prediction: Prediction | null;
}

export interface Alert {
  id: number; type: string; severity: 'info' | 'warning' | 'critical'; message: string;
  created_at: string; acknowledged_at: string | null;
}

export interface Command {
  id: number; type: string; status: string; created_at: string; done_at: string | null; result: string | null;
}

export interface WaterDay {
  day: string; delivered_ml: number; fertilizer_ml: number; drained_ml: number | null; diverted_ml: number | null;
  recovered_ml: number | null; rain_harvest_ml: number | null; control_planter_ml: number | null; notes: string | null;
}

export interface LabTest { id: number; sampled_on: string; source: string; ec_ms_cm: number | null; ph: number | null; notes: string | null }

export type Settings = Record<string, number | string | null>;

// ---------- formatting helpers ----------

export const fmtTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : '—';

export const fmtAgo = (iso: string | null | undefined) => {
  if (!iso) return 'never';
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
};

export const fmtIn = (iso: string) => {
  const m = Math.round((new Date(iso).getTime() - Date.now()) / 60000);
  if (m <= 0) return 'now';
  return m < 60 ? `in ${m} min` : `in ${Math.floor(m / 60)} h ${m % 60} min`;
};

export const fmtL = (ml: number | null | undefined) => (ml == null ? '—' : `${(ml / 1000).toFixed(2)} L`);

export const EVENT_LABELS: Record<string, string> = {
  watering: 'Watering', fertigation: 'Fertigation', rinse: 'Rinse', diversion: 'Drainage diversion',
  tank_low: 'Water tank low', tank_refilled: 'Tank refilled', sensor_fault: 'Sensor fault',
  safety_stop: 'Safety stop', reboot: 'Controller restart', wifi_reconnect: 'WiFi reconnected',
};
