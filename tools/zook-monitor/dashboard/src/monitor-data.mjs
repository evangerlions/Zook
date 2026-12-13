const checkNames = [
  ['process', 'HTTP health'],
  ['appConfig', 'Public app config'],
  ['sql', 'PostgreSQL'],
  ['feedback', 'Feedback'],
  ['llm', 'LLM calls'],
];

export const automationNames = [
  ['ops', 'Operations API'],
  ['lark', 'Lark'],
  ['email', 'Email'],
  ['codex', 'Codex'],
  ['emergency', 'Emergency publishing'],
];

const time = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'medium',
});

export function sampleTime(value) {
  const date = new Date(value ?? NaN);
  return Number.isNaN(date.getTime()) ? 'Awaiting first check' : time.format(date);
}

export function elapsedSince(value, now = Date.now()) {
  if (!Number.isFinite(value)) return '—';
  const seconds = Math.max(0, Math.floor((now - value) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m ago`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h ago`;
}

export function readChecks(snapshot) {
  const { checks = {}, signals = {}, checkSampledAt = {} } = snapshot;
  return checkNames.map(([id, label]) => {
    const sample = checks[id] ?? {};
    const hasAlert = signals[id] === 'down' ||
      (id === 'llm' && (signals.moderation === 'down' || signals.compaction === 'down'));
    const status = sample.status === 'ok' && hasAlert
      ? 'degraded'
      : sample.status ?? 'waiting';
    return { id, label, status, sampledAt: checkSampledAt[id], details: checkDetails(id, sample) };
  });
}

function checkDetails(id, sample) {
  const data = sample.data;
  if (id === 'sql' && data?.pool) {
    const { pool, blockers } = data;
    return [
      `${pool.idle} idle / ${pool.total} connections · ${pool.waiting} waiting`,
      `Pool checkout ${pool.checkoutMs} ms`,
      ...(blockers ? [`${blockers.blockedSessions} blocked · oldest idle transaction ${blockers.oldestIdleTransactionMs} ms`] : []),
    ];
  }
  if (id === 'feedback' && data) {
    return [
      `${data.pendingReplies} awaiting reply`,
      ...(data.oldestPendingAt ? [`Oldest activity ${sampleTime(data.oldestPendingAt)}`] : []),
    ];
  }
  if (id === 'llm' && data) {
    return [
      ...(data.compaction ? [`Compaction · ${data.compaction.keywordMasked} masked · ${data.compaction.hardTrim} trimmed · ${data.compaction.failed} failed / 15m`] : []),
      ...[['Business', data.business], ['Moderation', data.moderation]]
        .filter(([, counts]) => counts)
        .map(([label, counts]) =>
          `${label} · ${counts.success} OK · ${counts.failure} failed · ${counts.timeout} timed out · ${counts.cancelled} cancelled / ${data.windowMinutes}m`),
    ];
  }
  return [
    ...(sample.httpStatus != null ? [`HTTP ${sample.httpStatus} · ${sample.ms} ms`] : []),
    ...(typeof sample.reason === 'string' ? [sample.reason.replaceAll('_', ' ')] : []),
  ];
}

export function healthSummary(checks, stale) {
  const healthy = checks.filter(({ status }) => status === 'ok').length;
  const needsAttention = checks.filter(({ status }) => status === 'degraded' || status === 'down').length;
  if (stale) return { healthy, status: 'waiting', title: 'Last known service health' };
  if (checks.some(({ status }) => status === 'down')) {
    return { healthy, status: 'down', title: 'Service disruption' };
  }
  if (needsAttention) return { healthy, status: 'degraded', title: 'Some checks need attention' };
  if (healthy === checks.length) return { healthy, status: 'ok', title: 'All checks healthy' };
  return { healthy, status: 'waiting', title: 'Checks awaiting results' };
}

export function signalName(signal) {
  return ({
    service: 'Service',
    sql: 'PostgreSQL',
    feedback: 'Feedback',
    llm: 'LLM calls',
    moderation: 'Moderation',
    compaction: 'Chat compaction',
    opsAccess: 'Operations API',
  })[signal] ?? signal;
}

export async function fetchMonitor(path, signal) {
  const response = await fetch(path, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('Monitor unavailable');
  return response.json();
}
