import { useState } from 'react';
import { Status } from './api';
import { usePoll } from './hooks';
import Overview from './pages/Overview';
import History from './pages/History';
import Alerts from './pages/Alerts';
import Records from './pages/Records';
import SettingsPage from './pages/Settings';

const TABS = ['Overview', 'History', 'Alerts', 'Records', 'Settings'] as const;
type Tab = (typeof TABS)[number];

export default function App() {
  const [tab, setTab] = useState<Tab>('Overview');
  // Status is shared by the header and the overview, refreshed every 10 s.
  const status = usePoll<Status>('/status', 10_000);
  const s = status.data;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo" aria-hidden>◆</span> SmartDrip
          {s && <span className="muted"> · {s.device.name}</span>}
        </div>
        {s && (
          <span className={`pill ${s.device.online ? 'ok' : 'bad'}`}>
            {s.device.online ? 'Controller online' : 'Controller offline'}
          </span>
        )}
      </header>

      <nav className="tabs">
        {TABS.map((t) => (
          <button key={t} className={t === tab ? 'active' : ''} onClick={() => setTab(t)}>
            {t}
            {t === 'Alerts' && s && s.open_alerts > 0 && <span className="badge">{s.open_alerts}</span>}
          </button>
        ))}
      </nav>

      {status.error && <div className="banner bad">Cannot reach the backend: {status.error}</div>}

      <main>
        {tab === 'Overview' && <Overview status={s} reloadStatus={status.reload} />}
        {tab === 'History' && <History />}
        {tab === 'Alerts' && <Alerts onChange={status.reload} />}
        {tab === 'Records' && <Records />}
        {tab === 'Settings' && <SettingsPage />}
      </main>
    </div>
  );
}
