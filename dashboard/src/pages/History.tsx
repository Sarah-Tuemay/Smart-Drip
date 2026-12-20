import { useState } from 'react';
import { Event, EVENT_LABELS, exportUrl, fmtL, fmtTime } from '../api';
import { usePoll } from '../hooks';

const EXPORTS = ['readings', 'events', 'predictions', 'alerts', 'water_balance_daily', 'lab_tests'];

export default function History() {
  const [type, setType] = useState('');
  const events = usePoll<Event[]>(`/events${type ? `?type=${type}` : ''}`, 30_000);

  return (
    <div className="stack">
      <section className="card">
        <div className="card-head">
          <h3>Events (last 7 days)</h3>
          <select value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">All types</option>
            {Object.entries(EVENT_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
        <div className="scroll">
          <table>
            <thead>
              <tr><th>Time</th><th>Event</th><th>Pump</th><th>Run time</th><th>Volume</th><th>Trigger</th><th>Details</th></tr>
            </thead>
            <tbody>
              {(events.data ?? []).map((e) => (
                <tr key={e.id}>
                  <td>{fmtTime(e.started_at)}</td>
                  <td>{EVENT_LABELS[e.type] ?? e.type}</td>
                  <td>{e.pump ?? ''}</td>
                  <td>{e.run_s != null ? `${e.run_s} s` : ''}</td>
                  <td>{e.volume_ml != null ? fmtL(e.volume_ml) : ''}</td>
                  <td>{e.trigger ?? ''}</td>
                  <td className="muted small">{describe(e)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {events.data?.length === 0 && <p className="muted">No events in this period.</p>}
        </div>
      </section>

      <section className="card">
        <h3>Download data (CSV)</h3>
        <p className="muted small">For the analysis and the final report. Opens in Excel or Google Sheets.</p>
        <div className="buttons">
          {EXPORTS.map((t) => <a key={t} className="button secondary" href={exportUrl(t)} download>{t.replace(/_/g, ' ')}</a>)}
        </div>
      </section>
    </div>
  );
}

function describe(e: Event): string {
  const d = e.details ?? {};
  if (e.type === 'watering') {
    if (d.moisture_before === undefined) return '';
    return `${d.moisture_before}% → ${d.moisture_after}% in ${d.pulses} pulses (stopped: ${String(d.stop_reason).replace('_', ' ')})`;
  }
  if (e.type === 'diversion') return `until ${fmtTime(e.ended_at)}`;
  if (e.type === 'safety_stop') return String(d.reason ?? '');
  if (e.type === 'wifi_reconnect') return `offline ${d.offline_s} s`;
  return Object.keys(d).length ? JSON.stringify(d) : '';
}
