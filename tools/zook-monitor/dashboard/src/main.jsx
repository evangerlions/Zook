import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Alert, Button, ConfigProvider, Skeleton } from 'antd';

import { healthSummary, readChecks, sampleTime } from './monitor-data.mjs';
import { AutomationPanel, ChecksPanel, IncidentModal, IncidentsPanel } from './panels.jsx';
import { useMonitor } from './use-monitor.jsx';
import './style.css';

function Header({ loading, refresh }) {
  return (
    <header className="topbar">
      <div className="frame topbar-inner">
        <div className="brand">
          <span className="brand-icon" aria-hidden="true"><i /><i /><i /></span>
          Zook Monitor
        </div>
        <Button loading={loading} onClick={refresh} aria-label="Refresh">
          Refresh
        </Button>
      </div>
    </header>
  );
}

function Overview({ snapshot, failed, onOpen }) {
  const stale = failed || snapshot.stale === true;
  const checks = readChecks(snapshot);
  const health = healthSummary(checks, stale);
  return (
    <>
      <div className="overview-head">
        <p className="origin">{snapshot.origin}</p>
        <p className="last-sample">Last sample <strong>{sampleTime(snapshot.sampledAt)}</strong></p>
      </div>
      {stale && (
        <Alert className="notice" showIcon type="warning" title={
          failed ? 'Refresh failed. Showing last successful sample.' : 'Checks are late. Showing last successful sample.'
        } />
      )}
      <section className={`health health--${health.status}`} aria-label="Overall health">
        <div className="health-main">
          <span className="health-dot" aria-hidden="true" />
          <h1>{health.title}</h1>
        </div>
        <div className="health-count">
          <span><strong>{health.healthy}</strong> / {checks.length} healthy</span>
          <div className="health-gauge" aria-hidden="true">
            {checks.map(({ id, label, status }) => (
              <span title={`${label} · ${status}`} className={`gauge--${status}`} key={id} />
            ))}
          </div>
        </div>
      </section>
      <div className="board">
        <ChecksPanel checks={checks} />
        <aside className="operations" aria-label="Operations">
          <IncidentsPanel incidents={snapshot.incidents ?? []} onOpen={onOpen} />
          <AutomationPanel automation={snapshot.automation ?? {}} />
        </aside>
      </div>
    </>
  );
}

function MonitorApp() {
  const view = useMonitor();
  const [incident, setIncident] = useState(null);
  return (
    <ConfigProvider theme={{ token: { colorPrimary: '#14675d', borderRadius: 8 } }}>
      <Header loading={view.loading} refresh={view.refresh} />
      <main className="frame content">
        {view.snapshot ? (
          <Overview snapshot={view.snapshot} failed={view.failed} onOpen={setIncident} />
        ) : view.failed ? (
          <Alert type="error" showIcon title="Cannot reach the monitor" />
        ) : (
          <div className="panel initial" aria-label="Loading monitor data"><Skeleton active /></div>
        )}
      </main>
      <IncidentModal id={incident} onClose={() => setIncident(null)} />
    </ConfigProvider>
  );
}

createRoot(document.getElementById('root')).render(<MonitorApp />);
