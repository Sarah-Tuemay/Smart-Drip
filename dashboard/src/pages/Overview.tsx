import { useState } from 'react';
import {
  CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis, Legend,
} from 'recharts';
import { api, Command, Event, fmtAgo, fmtIn, fmtL, fmtTime, Reading, Status } from '../api';
import { usePoll } from '../hooks';

const RANGES = { '24 h': 24, '3 days': 72, '7 days': 168 } as const;
type Range = keyof typeof RANGES;

export default function Overview({ status, reloadStatus }: { status: Status | null; reloadStatus: () => void }) {
  const [range, setRange] = useState<Range>('24 h');
  const hours = RANGES[range];
  // Rounded to 10 minutes so the request URL stays the same between re-renders.
  const from = new Date(Math.floor(Date.now() / 600e3) * 600e3 - hours * 3600e3).toISOString();
  const readings = usePoll<Reading[]>(`/readings?from=${encodeURIComponent(from)}`, 60_000);
  const events = usePoll<Event[]>(`/events?from=${encodeURIComponent(from)}`, 60_000);
  const commands = usePoll<Command[]>('/commands', 5_000);
  const accuracy = usePoll<{ lead: string; predictions: number; mean_abs_error_min: number }[]>('/predictions/accuracy', 300_000);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  if (!status) return <p className="muted">Loading…</p>;
  const r = status.reading;
  const p = status.prediction;
  const predictionFresh = p && new Date(p.predicted_watering_at).getTime() > Date.now() - 3600e3;

  async function send(type: string, confirmText?: string) {
    if (confirmText && !window.confirm(confirmText)) return;
    setBusy(true);
    try {
      await api.post('/commands', { type });
      setMsg('Command sent. The controller picks it up within about 30 seconds.');
      commands.reload();
    } catch (e) {
      setMsg(`Failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  async function runPrediction() {
    const res = await api.post<{ status: string }>('/predictions/run');
    setMsg(res.status === 'ok' ? 'Prediction updated.' : `No prediction: ${res.status.replace(/_/g, ' ')}.`);
    reloadStatus();
  }

  async function fertRefilled() {
    if (!window.confirm('Mark fertilizer tank B as refilled to full?')) return;
    await api.post('/tank-b/refilled');
    reloadStatus();
  }

  // Chart data: readings as {x: ms, pct}, plus a dashed forecast line to the dry threshold.
  const chart = (readings.data ?? []).map((d) => ({ x: new Date(d.t).getTime(), pct: d.pct }));
  const forecast =
    predictionFresh && r
      ? [
          { x: new Date(r.t).getTime(), forecast: r.pct },
          { x: new Date(p!.predicted_watering_at).getTime(), forecast: status.thresholds.dry_pct },
        ]
      : [];
  const xMax = Math.max(Date.now(), ...forecast.map((f) => f.x));
  const markers = (events.data ?? []).filter((e) => e.type === 'watering' || e.type === 'fertigation');

  return (
    <div className="grid">
      {status.diversion_until && (
        <div className="banner warn span-all">
          Drainage diversion is on until {fmtTime(status.diversion_until)}: drainage goes to the separate container,
          not back to the water tank.
        </div>
      )}

      <section className="card">
        <h3>Soil moisture</h3>
        <div className="big">{r ? `${r.pct.toFixed(1)}%` : '—'}</div>
        <MoistureBar pct={r?.pct ?? 0} dry={status.thresholds.dry_pct} wet={status.thresholds.wet_pct} />
        <p className="muted small">
          Waters below {status.thresholds.dry_pct}%, stops at {status.thresholds.wet_pct}% · read {fmtAgo(r?.t)}
        </p>
      </section>

      <section className="card">
        <h3>Next watering (predicted)</h3>
        {predictionFresh ? (
          <>
            <div className="big">{fmtIn(p!.predicted_watering_at)}</div>
            <p className="small">{fmtTime(p!.predicted_watering_at)}</p>
            <p className="muted small">
              Drying {p!.drying_rate_pct_per_h.toFixed(2)}%/h · weather factor ×{p!.forecast_adjustment.toFixed(2)}
              {p!.expected_rain_into_tank_l != null && <> · rain into tank next 24 h ≈ {p!.expected_rain_into_tank_l} L</>}
            </p>
          </>
        ) : (
          <p className="muted">No current prediction yet. It needs about an hour of readings after a watering.</p>
        )}
        <button className="link" onClick={runPrediction}>Update now</button>
      </section>

      <section className="card">
        <h3>Tanks</h3>
        <div className="row">
          <span>Water tank A</span>
          {status.water_tank_ok == null ? <span className="muted">—</span> : (
            <span className={`pill ${status.water_tank_ok ? 'ok' : 'bad'}`}>{status.water_tank_ok ? 'OK' : 'LOW'}</span>
          )}
        </div>
        <div className="row">
          <span>Fertilizer tank B</span>
          <span>{status.fert_tank.left_pct}% (~{fmtL(status.fert_tank.left_ml)})</span>
        </div>
        <div className="bar"><div className={status.fert_tank.left_pct < 20 ? 'fill bad' : 'fill'} style={{ width: `${status.fert_tank.left_pct}%` }} /></div>
        <p className="muted small">Estimated from Pump B run time.</p>
        <button className="link" onClick={fertRefilled}>I refilled tank B</button>
      </section>

      <section className="card">
        <h3>Today</h3>
        <div className="row"><span>Water delivered</span><b>{fmtL(status.today.water_ml)}</b></div>
        <div className="row"><span>Fertilizer solution</span><b>{fmtL(status.today.fertilizer_ml)}</b></div>
        <div className="row"><span>Last event</span><span>{status.last_event ? `${status.last_event.type} · ${fmtAgo(status.last_event.started_at)}` : '—'}</span></div>
        <p className="muted small">Volume = pump run time × measured pump flow.</p>
      </section>

      <section className="card span-all">
        <div className="card-head">
          <h3>Moisture history</h3>
          <div className="seg">
            {(Object.keys(RANGES) as Range[]).map((k) => (
              <button key={k} className={k === range ? 'active' : ''} onClick={() => setRange(k)}>{k}</button>
            ))}
          </div>
        </div>
        <div style={{ height: 300 }}>
          <ResponsiveContainer>
            <LineChart margin={{ top: 10, right: 20, bottom: 0, left: -10 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e3e8e5" />
              <XAxis
                dataKey="x" type="number" scale="time" domain={[Date.now() - hours * 3600e3, xMax]}
                tickFormatter={(v) => new Date(v).toLocaleString([], hours > 24 ? { weekday: 'short', hour: '2-digit' } : { hour: '2-digit', minute: '2-digit' })}
                fontSize={12}
              />
              <YAxis domain={[0, 100]} unit="%" fontSize={12} />
              <Tooltip labelFormatter={(v) => new Date(v as number).toLocaleString()} formatter={(v: number) => `${v.toFixed(1)}%`} />
              <Legend />
              <ReferenceLine y={status.thresholds.wet_pct} stroke="#2f7fb8" strokeDasharray="4 4" label={{ value: 'wet', fontSize: 11, position: 'insideTopRight' }} />
              <ReferenceLine y={status.thresholds.dry_pct} stroke="#c4572a" strokeDasharray="4 4" label={{ value: 'dry', fontSize: 11, position: 'insideBottomRight' }} />
              {markers.map((e) => (
                <ReferenceLine key={e.id} x={new Date(e.started_at).getTime()} stroke={e.type === 'watering' ? '#2f7fb8' : '#7b5cc4'} strokeOpacity={0.5} />
              ))}
              <Line data={chart} dataKey="pct" name="Moisture" stroke="#1f7a4c" dot={false} strokeWidth={2} isAnimationActive={false} />
              <Line data={forecast} dataKey="forecast" name="Prediction" stroke="#1f7a4c" strokeDasharray="6 5" dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
        <p className="muted small">Vertical lines: blue = watering, purple = fertigation.</p>
      </section>

      <section className="card">
        <h3>Controls</h3>
        <div className="buttons">
          <button disabled={busy} onClick={() => send('water_now')}>Water now</button>
          <button disabled={busy} onClick={() => send('start_fertigation', 'Start fertigation? Pump B runs, then Pump A rinses the line.')}>Start fertigation</button>
          <button disabled={busy} className="danger" onClick={() => send('stop_all')}>Stop all pumps</button>
        </div>
        {msg && <p className="small">{msg}</p>}
        <table className="compact">
          <tbody>
            {(commands.data ?? []).filter((c) => c.type !== 'reload_settings').slice(0, 5).map((c) => (
              <tr key={c.id}>
                <td>{c.type.replace(/_/g, ' ')}</td>
                <td><span className={`pill ${c.status === 'done' ? 'ok' : c.status === 'failed' || c.status === 'expired' ? 'bad' : ''}`}>{c.status}</span></td>
                <td className="muted">{fmtAgo(c.created_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="card">
        <h3>Prediction accuracy</h3>
        {accuracy.data && accuracy.data.length > 0 ? (
          <table className="compact">
            <thead><tr><th>Made</th><th>Count</th><th>Avg error</th></tr></thead>
            <tbody>
              {accuracy.data.map((a) => (
                <tr key={a.lead}><td>{a.lead}</td><td>{a.predictions}</td><td>{a.mean_abs_error_min} min</td></tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">Filled in after the first automatic waterings that had a prediction.</p>
        )}
      </section>
    </div>
  );
}

function MoistureBar({ pct, dry, wet }: { pct: number; dry: number; wet: number }) {
  return (
    <div className="mbar">
      <div className="fill" style={{ width: `${Math.min(100, pct)}%`, background: pct < dry ? '#c4572a' : '#1f7a4c' }} />
      <div className="tick" style={{ left: `${dry}%` }} />
      <div className="tick" style={{ left: `${wet}%` }} />
    </div>
  );
}
