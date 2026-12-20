import { api, Alert, fmtAgo, fmtTime } from '../api';
import { usePoll } from '../hooks';

export default function Alerts({ onChange }: { onChange: () => void }) {
  const alerts = usePoll<Alert[]>('/alerts', 15_000);

  async function ack(id: number) {
    await api.patch(`/alerts/${id}/ack`);
    alerts.reload();
    onChange();
  }

  const open = (alerts.data ?? []).filter((a) => !a.acknowledged_at);
  const closed = (alerts.data ?? []).filter((a) => a.acknowledged_at);

  return (
    <div className="stack">
      <section className="card">
        <h3>Open alerts</h3>
        {open.length === 0 && <p className="muted">Nothing needs attention.</p>}
        {open.map((a) => (
          <div key={a.id} className={`alert ${a.severity}`}>
            <div>
              <b>{a.type.replace(/_/g, ' ')}</b> <span className="muted small">· {fmtAgo(a.created_at)}</span>
              <div>{a.message}</div>
            </div>
            <button onClick={() => ack(a.id)}>Mark as handled</button>
          </div>
        ))}
      </section>
      <section className="card">
        <h3>Handled</h3>
        <table className="compact">
          <tbody>
            {closed.slice(0, 30).map((a) => (
              <tr key={a.id}>
                <td>{fmtTime(a.created_at)}</td>
                <td>{a.type.replace(/_/g, ' ')}</td>
                <td className="muted small">{a.message}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
