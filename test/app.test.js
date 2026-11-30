'use strict';
process.env.LOG_DIR = require('os').tmpdir() + '/taskflow-test-logs';
const test = require('node:test');
const assert = require('node:assert');
const { createApp, recordDeployment, getDeployments } = require('../app');

let server, base;
test.before(async () => {
  server = createApp();
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

test('GET /health returns ok', async () => {
  const res = await fetch(base + '/health');
  assert.strictEqual(res.status, 200);
  const body = await res.json();
  assert.strictEqual(body.status, 'ok');
  assert.strictEqual(typeof body.uptimeSeconds, 'number');
});

test('GET / serves the web page', async () => {
  const res = await fetch(base + '/');
  assert.strictEqual(res.status, 200);
  assert.match(await res.text(), /TaskFlow/);
});

test('create, toggle and delete a task', async () => {
  let res = await fetch(base + '/api/tasks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Write report' }) });
  assert.strictEqual(res.status, 201);
  const task = await res.json();
  res = await fetch(`${base}/api/tasks/${task.id}`, { method: 'PATCH' });
  assert.strictEqual((await res.json()).done, true);
  res = await fetch(`${base}/api/tasks/${task.id}`, { method: 'DELETE' });
  assert.strictEqual(res.status, 200);
});

test('rejects an empty title', async () => {
  const res = await fetch(base + '/api/tasks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: '  ' }) });
  assert.strictEqual(res.status, 400);
});

test('GET /metrics exposes Prometheus metrics', async () => {
  const text = await (await fetch(base + '/metrics')).text();
  assert.match(text, /http_requests_total/);
  assert.match(text, /app_uptime_seconds/);
});

test('GET /ready reports readiness', async () => {
  const res = await fetch(base + '/ready');
  assert.strictEqual(res.status, 200);
  assert.strictEqual((await res.json()).ready, true);
});

test('GET /api/info returns build metadata', async () => {
  const info = await (await fetch(base + '/api/info')).json();
  for (const k of ['version', 'build', 'commit', 'host', 'node']) assert.ok(k in info, `missing ${k}`);
});

test('GET /api/system returns CPU, memory and disk', async () => {
  const sys = await (await fetch(base + '/api/system')).json();
  assert.strictEqual(typeof sys.cpuPercent, 'number');
  assert.ok(sys.memory.totalMB > 0);
  assert.ok(sys.cores >= 1);
});

test('GET /api/stats counts user requests', async () => {
  await fetch(base + '/api/tasks');
  const st = await (await fetch(base + '/api/stats')).json();
  assert.ok(st.total >= 1);
  assert.strictEqual(typeof st.avgMs, 'number');
});

test('deployment history records a start and logs are readable', async () => {
  recordDeployment();
  assert.ok(getDeployments().length >= 1);
  assert.ok(Array.isArray(await (await fetch(base + '/api/deployments')).json()));
  assert.ok(Array.isArray(await (await fetch(base + '/api/logs?lines=10')).json()));
});

test('chaos endpoints are disabled by default', async () => {
  const res = await fetch(base + '/api/chaos/cpu', { method: 'POST' });
  assert.strictEqual(res.status, 403);
});

test('metrics include build info and latency counters', async () => {
  const text = await (await fetch(base + '/metrics')).text();
  assert.match(text, /app_build_info\{/);
  assert.match(text, /http_request_duration_seconds_count/);
  assert.match(text, /app_host_cpu_percent/);
});
