import React, { useEffect, useState } from "react";

import { Alert, Modal, Skeleton, Tag } from 'antd';

import { automationNames, elapsedSince, sampleTime, signalName } from './monitor-data.mjs';
import { useIncident } from './use-monitor.jsx';

export function Status({ tone, children }) {
  return <Tag className={`status status--${tone}`} bordered={false}>{children ?? tone}</Tag>;
}

export function ChecksPanel({ checks }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <section className="panel checks" aria-labelledby="checks-title">
      <h2 id="checks-title">Service checks</h2>
      <div className="check-labels" aria-hidden="true">
        <span>Service</span><span>Latest sample</span><span>Checked</span><span>Status</span>
      </div>
      <ul className="check-list">
        {checks.map(({ id, label, details, sampledAt, status }) => (
          <li className="check-row" data-check={id} key={id}>
            <strong>{label}</strong>
            <div className="reading">
              {details.length ? details.map((line) => <div key={line}>{line}</div>) : '—'}
            </div>
            <div className="check-age">
              <span className="check-age-label">Checked </span>
              {Number.isFinite(sampledAt) ? (
                <time
                  aria-label={`Checked ${elapsedSince(sampledAt, now)}`}
                  dateTime={new Date(sampledAt).toISOString()}
                  title={sampleTime(sampledAt)}
                >
                  {elapsedSince(sampledAt, now)}
                </time>
              ) : '—'}
            </div>
            <div className="check-status"><Status tone={status} /></div>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function IncidentsPanel({ incidents, onOpen }) {
  return (
    <section className="panel" aria-labelledby="incidents-title">
      <h2 id="incidents-title">Recent incidents</h2>
      {incidents.length === 0 ? <p className="empty">No incidents recorded</p> : (
        <ul className="incident-list">
          {incidents.map((item) => (
            <li key={item.id}>
              <button className="incident" type="button" onClick={() => onOpen(item.id)}>
                <span>
                  <strong>{signalName(item.signal)}</strong>
                  <span className="incident-time">{sampleTime(item.openedAt)}</span>
                  <span className="incident-time">Investigation · {item.investigation}</span>
                </span>
                <Status tone={item.state === 'open' ? item.severity === 'critical' ? 'down' : 'degraded' : 'ok'}>
                  {item.state}
                </Status>
                <span className="chevron" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function AutomationPanel({ automation }) {
  return (
    <section className="panel" aria-labelledby="automation-title">
      <h2 id="automation-title">Automation</h2>
      <dl className="automation">
        {automationNames.map(([id, label]) => (
          <div key={id}>
            <dt>{label}</dt>
            <dd className={automation[id] ? 'enabled' : undefined}>
              {automation[id] ? 'Enabled' : 'Not configured'}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function IncidentModal({ id, onClose }) {
  const result = useIncident(id);
  return (
    <Modal title="Incident details" open={Boolean(id)} onCancel={onClose} footer={null} width={620}>
      {result?.failed ? <Alert type="error" description="Could not load incident." /> : result?.detail ? (
        <>
          <div className="incident-meta">
            <strong>{result.detail.id}</strong>
            <span>{result.detail.severity} · {result.detail.state}</span>
          </div>
          <pre className="incident-context">{JSON.stringify(result.detail.context, null, 2)}</pre>
        </>
      ) : <Skeleton active paragraph={{ rows: 2 }} />}
    </Modal>
  );
}
