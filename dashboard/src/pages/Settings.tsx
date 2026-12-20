import { FormEvent, useState } from 'react';
import { api, Settings } from '../api';
import { usePoll } from '../hooks';

interface Field { key: string; label: string; unit?: string; step?: string; hint?: string }

const GROUPS: { title: string; who: string; fields: Field[] }[] = [
  {
    title: 'Sensor calibration', who: 'ECE team',
    fields: [
      { key: 'sensor_dry_raw', label: 'Raw value in dry soil', hint: 'Sensor in completely dry soil' },
      { key: 'sensor_wet_raw', label: 'Raw value in saturated soil', hint: 'Sensor in fully wet soil' },
    ],
  },
  {
    title: 'Watering', who: 'Agreed by the group',
    fields: [
      { key: 'dry_threshold_pct', label: 'Start watering below', unit: '%', step: '0.5' },
      { key: 'wet_threshold_pct', label: 'Stop watering at', unit: '%', step: '0.5' },
      { key: 'pulse_s', label: 'Pump time per pulse', unit: 's' },
      { key: 'soak_s', label: 'Soak time between pulses', unit: 's' },
      { key: 'max_run_s', label: 'Maximum pump time per watering', unit: 's', hint: 'Safety limit' },
    ],
  },
  {
    title: 'Fertigation', who: 'Chemical team',
    fields: [
      { key: 'fert_run_s', label: 'Pump B time', unit: 's' },
      { key: 'rinse_s', label: 'Rinse time (Pump A)', unit: 's' },
      { key: 'diversion_min', label: 'Divert drainage after feeding', unit: 'min' },
      { key: 'fert_tank_capacity_ml', label: 'Tank B capacity', unit: 'mL' },
      { key: 'ec_limit_ms_cm', label: 'Salt limit (EC)', unit: 'mS/cm', step: '0.1' },
    ],
  },
  {
    title: 'Pumps and site', who: 'Mechanical and environmental teams',
    fields: [
      { key: 'pump_a_flow_ml_s', label: 'Pump A measured flow', unit: 'mL/s', step: '0.1' },
      { key: 'pump_b_flow_ml_s', label: 'Pump B measured flow', unit: 'mL/s', step: '0.1' },
      { key: 'roof_area_m2', label: 'Roof area (rain collection)', unit: 'm²', step: '0.01' },
      { key: 'latitude', label: 'Latitude', step: '0.0001' },
      { key: 'longitude', label: 'Longitude', step: '0.0001' },
    ],
  },
];

export default function SettingsPage() {
  const settings = usePoll<Settings>('/settings');
  const [msg, setMsg] = useState('');

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body: Record<string, number> = {};
    for (const g of GROUPS) for (const field of g.fields) {
      const v = f.get(field.key);
      if (v !== null && v !== '' && Number(v) !== Number(settings.data?.[field.key])) body[field.key] = Number(v);
    }
    if (Object.keys(body).length === 0) return setMsg('Nothing changed.');
    try {
      await api.put('/settings', body);
      setMsg('Saved. The controller downloads the new settings within about 30 seconds.');
      settings.reload();
    } catch (err) {
      setMsg(`Not saved: ${(err as Error).message}`);
    }
  }

  if (!settings.data) return <p className="muted">Loading…</p>;
  return (
    <form className="stack" onSubmit={submit} key={String(settings.data.updated_at)}>
      {GROUPS.map((g) => (
        <section className="card" key={g.title}>
          <h3>{g.title} <span className="muted small">· {g.who}</span></h3>
          <div className="settings-grid">
            {g.fields.map((f) => (
              <label key={f.key}>
                {f.label}{f.unit && <span className="muted"> ({f.unit})</span>}
                <input name={f.key} type="number" step={f.step ?? '1'} defaultValue={String(settings.data![f.key] ?? '')} />
                {f.hint && <span className="muted small">{f.hint}</span>}
              </label>
            ))}
          </div>
        </section>
      ))}
      <div className="buttons">
        <button type="submit">Save settings</button>
        {msg && <span className="small">{msg}</span>}
      </div>
    </form>
  );
}
