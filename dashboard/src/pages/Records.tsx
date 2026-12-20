import { FormEvent, useState } from 'react';
import { api, fmtL, LabTest, WaterDay } from '../api';
import { usePoll } from '../hooks';

/** Data measured by hand: daily water balance (environmental team) and lab tests (chemical team). */
export default function Records() {
  const balance = usePoll<WaterDay[]>('/water-balance');
  const tests = usePoll<LabTest[]>('/lab-tests');
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="stack">
      <section className="card">
        <h3>Daily water balance</h3>
        <p className="muted small">
          Delivered and fertilizer come from pump run times. Enter the measured values for each day.
        </p>
        <WaterForm today={today} onSaved={balance.reload} />
        <div className="scroll">
          <table>
            <thead>
              <tr><th>Day</th><th>Delivered</th><th>Fertilizer</th><th>Drained</th><th>Diverted</th><th>Recovered</th><th>Rain</th><th>Hand-watered control</th><th>Notes</th></tr>
            </thead>
            <tbody>
              {(balance.data ?? []).slice().reverse().map((d) => (
                <tr key={d.day}>
                  <td>{d.day}</td><td>{fmtL(d.delivered_ml)}</td><td>{fmtL(d.fertilizer_ml)}</td><td>{fmtL(d.drained_ml)}</td>
                  <td>{fmtL(d.diverted_ml)}</td><td>{fmtL(d.recovered_ml)}</td><td>{fmtL(d.rain_harvest_ml)}</td>
                  <td>{fmtL(d.control_planter_ml)}</td><td className="small">{d.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <h3>Lab tests (salt and pH)</h3>
        <LabForm today={today} onSaved={tests.reload} />
        <table className="compact">
          <thead><tr><th>Date</th><th>Sample</th><th>EC (mS/cm)</th><th>pH</th><th>Notes</th></tr></thead>
          <tbody>
            {(tests.data ?? []).map((t) => (
              <tr key={t.id}><td>{t.sampled_on}</td><td>{t.source.replace('_', ' ')}</td><td>{t.ec_ms_cm ?? '—'}</td><td>{t.ph ?? '—'}</td><td className="small">{t.notes}</td></tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

/** Turns "" into undefined and "0.25" (litres) into 250 (mL). */
const litresToMl = (v: FormDataEntryValue | null) => (v === null || v === '' ? undefined : Math.round(Number(v) * 1000));
const num = (v: FormDataEntryValue | null) => (v === null || v === '' ? undefined : Number(v));

function WaterForm({ today, onSaved }: { today: string; onSaved: () => void }) {
  const [msg, setMsg] = useState('');
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try {
      await api.post('/water-balance', {
        day: f.get('day'),
        drained_ml: litresToMl(f.get('drained')),
        diverted_ml: litresToMl(f.get('diverted')),
        recovered_ml: litresToMl(f.get('recovered')),
        rain_harvest_ml: litresToMl(f.get('rain')),
        control_planter_ml: litresToMl(f.get('control')),
        notes: (f.get('notes') as string) || undefined,
      });
      setMsg('Saved.');
      e.currentTarget.reset();
      onSaved();
    } catch (err) {
      setMsg((err as Error).message);
    }
  }
  return (
    <form className="form-row" onSubmit={submit}>
      <label>Day<input name="day" type="date" defaultValue={today} required /></label>
      <label>Drained (L)<input name="drained" type="number" step="0.01" min="0" /></label>
      <label>Diverted (L)<input name="diverted" type="number" step="0.01" min="0" /></label>
      <label>Recovered (L)<input name="recovered" type="number" step="0.01" min="0" /></label>
      <label>Rain (L)<input name="rain" type="number" step="0.01" min="0" /></label>
      <label>Control (L)<input name="control" type="number" step="0.01" min="0" /></label>
      <label className="wide">Notes<input name="notes" maxLength={500} /></label>
      <button type="submit">Save day</button>
      {msg && <span className="small">{msg}</span>}
    </form>
  );
}

function LabForm({ today, onSaved }: { today: string; onSaved: () => void }) {
  const [msg, setMsg] = useState('');
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try {
      await api.post('/lab-tests', {
        sampled_on: f.get('date'),
        source: f.get('source'),
        ec_ms_cm: num(f.get('ec')),
        ph: num(f.get('ph')),
        notes: (f.get('notes') as string) || undefined,
      });
      setMsg('Saved.');
      e.currentTarget.reset();
      onSaved();
    } catch (err) {
      setMsg((err as Error).message);
    }
  }
  return (
    <form className="form-row" onSubmit={submit}>
      <label>Date<input name="date" type="date" defaultValue={today} required /></label>
      <label>Sample
        <select name="source">
          <option value="tank_a">Tank A (water)</option>
          <option value="tank_b">Tank B (fertilizer)</option>
          <option value="drainage">Drainage</option>
          <option value="filter_out">After filter</option>
          <option value="rain">Rain</option>
        </select>
      </label>
      <label>EC (mS/cm)<input name="ec" type="number" step="0.01" min="0" /></label>
      <label>pH<input name="ph" type="number" step="0.1" min="0" max="14" /></label>
      <label className="wide">Notes<input name="notes" maxLength={500} /></label>
      <button type="submit">Save test</button>
      {msg && <span className="small">{msg}</span>}
    </form>
  );
}
