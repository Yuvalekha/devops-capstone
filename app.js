'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Worker } = require('worker_threads');

const LOG_DIR = process.env.LOG_DIR || path.join(__dirname, 'logs');
const VERSION = require('./package.json').version;
const QUIET = new Set(['/health', '/ready', '/metrics', '/api/system', '/api/stats', '/api/logs', '/api/deployments', '/api/info']);

const meta = () => ({
  name: 'TaskFlow', version: VERSION,
  build: process.env.BUILD_NUMBER || 'local',
  commit: process.env.GIT_COMMIT || 'unknown',
  buildTime: process.env.BUILD_TIME || 'unknown',
  image: process.env.IMAGE_TAG || 'local',
  host: os.hostname(), node: process.version,
  startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(),
  chaosEnabled: process.env.ENABLE_CHAOS === 'true',
});

const today = () => new Date().toISOString().slice(0, 10);

function log(level, message, extra = {}) {
  const line = JSON.stringify({ time: new Date().toISOString(), level, message, ...extra });
  console.log(line);
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(path.join(LOG_DIR, `app-${today()}.log`), line + '\n');
  } catch (_) { /* logging must never crash the app */ }
}

// ---- deployment history (one record per container start; persisted on the log volume) ----
function recordDeployment() {
  const m = meta();
  const rec = { time: new Date().toISOString(), version: m.version, build: m.build, commit: m.commit, host: m.host };
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(path.join(LOG_DIR, 'deployments.jsonl'), JSON.stringify(rec) + '\n');
  } catch (_) { /* ignore */ }
  return rec;
}
function getDeployments(limit = 10) {
  try {
    const lines = fs.readFileSync(path.join(LOG_DIR, 'deployments.jsonl'), 'utf8').split('\n').filter(Boolean);
    const out = [];
    for (const l of lines.slice(-limit).reverse()) { try { out.push(JSON.parse(l)); } catch (_) { /* skip bad line */ } }
    return out;
  } catch (_) { return []; }
}
function tailLogs(n = 50) {
  const file = path.join(LOG_DIR, `app-${today()}.log`);
  try {
    const { size } = fs.statSync(file);
    const len = Math.min(size, 65536);
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(file, 'r');
    fs.readSync(fd, buf, 0, len, size - len);
    fs.closeSync(fd);
    return buf.toString('utf8').split('\n').filter(Boolean).slice(-n);
  } catch (_) { return []; }
}

// ---- system sampling (CPU % computed every 2s) ----
const cpuTimes = () => {
  let idle = 0, total = 0;
  for (const c of os.cpus()) { for (const k in c.times) total += c.times[k]; idle += c.times.idle; }
  return { idle, total };
};
let prevCpu = cpuTimes();
let cpuPct = 0;
setInterval(() => {
  const cur = cpuTimes();
  const dt = cur.total - prevCpu.total, di = cur.idle - prevCpu.idle;
  cpuPct = dt > 0 ? Math.round((1 - di / dt) * 1000) / 10 : 0;
  prevCpu = cur;
}, 2000).unref();

async function systemInfo() {
  const total = os.totalmem(), free = os.freemem();
  let disk = null;
  try {
    const s = await fs.promises.statfs('/');
    const t = s.blocks * s.bsize, f = s.bavail * s.bsize;
    disk = { totalGB: +(t / 1e9).toFixed(1), usedGB: +((t - f) / 1e9).toFixed(1), usedPercent: +(((t - f) / t) * 100).toFixed(1) };
  } catch (_) { /* statfs unavailable */ }
  return {
    cpuPercent: cpuPct, cores: os.cpus().length, load: os.loadavg().map((x) => +x.toFixed(2)),
    memory: { totalMB: Math.round(total / 1048576), usedMB: Math.round((total - free) / 1048576), usedPercent: +(((total - free) / total) * 100).toFixed(1) },
    disk, processRssMB: Math.round(process.memoryUsage().rss / 1048576),
    uptimeSeconds: Math.floor(process.uptime()),
  };
}

// ---- chaos / load-test helper (bounded, only when ENABLE_CHAOS=true) ----
let stress = { active: false, until: 0 };
function startStress(seconds) {
  const n = os.cpus().length;
  let remaining = n;
  stress = { active: true, until: Date.now() + seconds * 1000 };
  for (let i = 0; i < n; i++) {
    const w = new Worker(`const end = Date.now() + ${seconds * 1000}; while (Date.now() < end) { Math.sqrt(Math.random()); }`, { eval: true });
    w.on('error', () => {});
    w.on('exit', () => { if (--remaining === 0) stress.active = false; });
  }
}

function createApp() {
  let tasks = [{ id: 1, title: 'Push code to GitHub', done: true }, { id: 2, title: 'Watch Jenkins deploy it', done: false }];
  let nextId = 3;
  const counters = {};            // "method|route|status" -> count
  let durSum = 0, durCount = 0, errors5xx = 0;
  const html = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');

  const send = (res, status, body, type = 'application/json') => {
    res.writeHead(status, { 'Content-Type': type });
    res.end(type === 'application/json' ? JSON.stringify(body) : body);
  };
  const readBody = (req) => new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1e5) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { resolve(null); } });
  });

  function stats() {
    let total = 0, errors = 0;
    const byRoute = {};
    for (const [k, v] of Object.entries(counters)) {
      const [method, route, status] = k.split('|');
      if (QUIET.has(route)) continue;           // ignore dashboard polling & probes
      total += v; if (Number(status) >= 500) errors += v;
      byRoute[`${method} ${route}`] = (byRoute[`${method} ${route}`] || 0) + v;
    }
    return { total, errors, avgMs: durCount ? +((durSum / durCount) * 1000).toFixed(2) : 0, byRoute };
  }

  function metrics() {
    const m = meta();
    const mem = process.memoryUsage();
    const totalMem = os.totalmem();
    let out = '# HELP http_requests_total Total HTTP requests\n# TYPE http_requests_total counter\n';
    for (const [k, v] of Object.entries(counters)) {
      const [method, route, status] = k.split('|');
      out += `http_requests_total{method="${method}",route="${route}",status="${status}"} ${v}\n`;
    }
    out += '# HELP http_request_errors_total HTTP 5xx responses\n# TYPE http_request_errors_total counter\n' + `http_request_errors_total ${errors5xx}\n`;
    out += '# HELP http_request_duration_seconds_sum Total time spent serving requests\n# TYPE http_request_duration_seconds_sum counter\n' + `http_request_duration_seconds_sum ${durSum.toFixed(6)}\n`;
    out += '# HELP http_request_duration_seconds_count Requests timed\n# TYPE http_request_duration_seconds_count counter\n' + `http_request_duration_seconds_count ${durCount}\n`;
    out += '# HELP app_build_info Build metadata (value is always 1)\n# TYPE app_build_info gauge\n' + `app_build_info{version="${m.version}",build="${m.build}",commit="${m.commit}"} 1\n`;
    out += '# HELP app_tasks_total Number of tasks stored\n# TYPE app_tasks_total gauge\n' + `app_tasks_total ${tasks.length}\n`;
    out += '# HELP app_uptime_seconds App uptime\n# TYPE app_uptime_seconds gauge\n' + `app_uptime_seconds ${Math.floor(process.uptime())}\n`;
    out += '# HELP app_memory_rss_bytes Resident memory\n# TYPE app_memory_rss_bytes gauge\n' + `app_memory_rss_bytes ${mem.rss}\n`;
    out += '# HELP app_host_cpu_percent Host CPU usage seen by the app\n# TYPE app_host_cpu_percent gauge\n' + `app_host_cpu_percent ${cpuPct}\n`;
    out += '# HELP app_host_memory_used_percent Host memory usage seen by the app\n# TYPE app_host_memory_used_percent gauge\n' + `app_host_memory_used_percent ${(((totalMem - os.freemem()) / totalMem) * 100).toFixed(1)}\n`;
    out += '# HELP app_stress_test_active 1 while the CPU stress test is running\n# TYPE app_stress_test_active gauge\n' + `app_stress_test_active ${stress.active ? 1 : 0}\n`;
    return out;
  }

  return http.createServer(async (req, res) => {
    const start = process.hrtime.bigint();
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    let route = p;
    const m = p.match(/^\/api\/tasks\/(\d+)$/);
    if (m) route = '/api/tasks/:id';
    res.on('finish', () => {
      const secs = Number(process.hrtime.bigint() - start) / 1e9;
      const key = `${req.method}|${route}|${res.statusCode}`;
      counters[key] = (counters[key] || 0) + 1;
      durSum += secs; durCount += 1;
      if (res.statusCode >= 500) errors5xx += 1;
      if (!QUIET.has(route)) log(res.statusCode >= 500 ? 'error' : 'info', 'request', { method: req.method, path: p, status: res.statusCode });
    });

    // ---- pages & probes ----
    if (req.method === 'GET' && p === '/') return send(res, 200, html, 'text/html; charset=utf-8');
    if (req.method === 'GET' && p === '/health') {            // liveness
      let logsWritable = false;
      try { fs.accessSync(LOG_DIR, fs.constants.W_OK); logsWritable = true; } catch (_) { /* not yet created */ }
      return send(res, 200, { status: 'ok', uptimeSeconds: Math.floor(process.uptime()), logsWritable });
    }
    if (req.method === 'GET' && p === '/ready') return send(res, 200, { ready: true });   // readiness
    if (req.method === 'GET' && p === '/metrics') return send(res, 200, metrics(), 'text/plain; version=0.0.4');

    // ---- DevOps dashboard API ----
    if (req.method === 'GET' && p === '/api/info') return send(res, 200, meta());
    if (req.method === 'GET' && p === '/api/system') return send(res, 200, { ...(await systemInfo()), stress });
    if (req.method === 'GET' && p === '/api/stats') return send(res, 200, stats());
    if (req.method === 'GET' && p === '/api/deployments') return send(res, 200, getDeployments());
    if (req.method === 'GET' && p === '/api/logs') {
      const n = Math.min(Math.max(parseInt(url.searchParams.get('lines'), 10) || 50, 1), 200);
      return send(res, 200, tailLogs(n));
    }
    if (p.startsWith('/api/chaos/')) {
      if (req.method !== 'POST') return send(res, 405, { error: 'use POST' });
      if (process.env.ENABLE_CHAOS !== 'true') return send(res, 403, { error: 'chaos endpoints are disabled (start the app with ENABLE_CHAOS=true)' });
      if (p === '/api/chaos/cpu') {
        const seconds = Math.min(Math.max(parseInt(url.searchParams.get('seconds'), 10) || 30, 5), 120);
        if (stress.active) return send(res, 409, { error: 'stress test already running' });
        startStress(seconds);
        log('warn', 'CPU stress test started', { seconds });
        return send(res, 202, { started: true, seconds, cores: os.cpus().length });
      }
      if (p === '/api/chaos/error') return send(res, 500, { error: 'simulated failure' });
      if (p === '/api/chaos/crash') {
        log('error', 'simulated crash requested - exiting in 1s');
        send(res, 200, { message: 'crashing in 1 second; Docker should restart the container' });
        setTimeout(() => process.exit(1), 1000);
        return;
      }
    }

    // ---- task API ----
    if (req.method === 'GET' && p === '/api/tasks') return send(res, 200, tasks);
    if (req.method === 'POST' && p === '/api/tasks') {
      const body = await readBody(req);
      if (!body || typeof body.title !== 'string' || !body.title.trim()) return send(res, 400, { error: 'title is required' });
      const task = { id: nextId++, title: body.title.trim().slice(0, 120), done: false };
      tasks.push(task);
      return send(res, 201, task);
    }
    if (m && req.method === 'PATCH') {
      const task = tasks.find((t) => t.id === Number(m[1]));
      if (!task) return send(res, 404, { error: 'not found' });
      task.done = !task.done;
      return send(res, 200, task);
    }
    if (m && req.method === 'DELETE') {
      const before = tasks.length;
      tasks = tasks.filter((t) => t.id !== Number(m[1]));
      return send(res, before === tasks.length ? 404 : 200, before === tasks.length ? { error: 'not found' } : { deleted: true });
    }
    return send(res, 404, { error: 'not found' });
  });
}

module.exports = { createApp, log, recordDeployment, getDeployments };
