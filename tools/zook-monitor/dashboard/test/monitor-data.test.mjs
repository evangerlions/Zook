import assert from 'node:assert/strict';
import test from 'node:test';

import { elapsedSince, healthSummary, readChecks, sampleTime } from '../src/monitor-data.mjs';

test('reports degraded feedback and moderation signals alongside failed probes', () => {
  const checks = readChecks({
    checks: {
      process: { status: 'ok', httpStatus: 200, ms: 19 },
      appConfig: { status: 'down', httpStatus: 503, ms: 44 },
      feedback: { status: 'ok', data: { pendingReplies: 52 } },
      llm: { status: 'ok' },
    },
    signals: { feedback: 'down', moderation: 'down' },
  });
  assert.deepEqual(checks.map(({ status }) => status), ['ok', 'down', 'waiting', 'degraded', 'degraded']);
  assert.deepEqual(checks[2].details, []);
  assert.equal(checks[3].details[0], '52 awaiting reply');
  assert.equal(healthSummary(checks, false).title, 'Service disruption');
  assert.equal(healthSummary(checks, true).title, 'Last known service health');
});

test('waiting state does not represent missing data as healthy', () => {
  assert.equal(healthSummary(readChecks({}), false).status, 'waiting');
  assert.equal(sampleTime(null), 'Awaiting first check');
});

test('formats the age of a completed check without using the dashboard timestamp', () => {
  const [process, , , feedback] = readChecks({
    sampledAt: 94_000,
    checkSampledAt: { process: 91_000, feedback: 29_000 },
  });
  assert.equal(elapsedSince(process.sampledAt, 95_800), '4s ago');
  assert.equal(elapsedSince(feedback.sampledAt, 95_800), '1m 6s ago');
  assert.equal(elapsedSince(undefined, 95_800), '—');
  assert.equal(elapsedSince(97_000, 95_800), '0s ago');
});
