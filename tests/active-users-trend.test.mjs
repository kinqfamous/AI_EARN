import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sql = readFileSync(path.join(root, 'supabase/migrations/202612090002_admin_active_users_trend.sql'), 'utf8');
const ui = readFileSync(path.join(root, 'public/admin-operations-center/live.js'), 'utf8');
const require = createRequire(import.meta.url);
const originalResolve = Module._resolveFilename;
const originalLoad = Module._load;
const originalTsLoader = require.extensions['.ts'];
let authorized = false;
let rpcResult = { period: 'daily', interval: 'daily', data: [] };
const rpcCalls = [];

function aggregate(rows, period) {
  const dayKey = (date) => date;
  const weekKey = (date) => {
    const d = new Date(`${date}T00:00:00.000Z`);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  };
  const monthKey = (date) => `${date.slice(0, 7)}-01`;
  const keyFor = period === 'daily' ? dayKey : period === 'weekly' ? weekKey : monthKey;
  const counts = new Map();
  for (const row of rows.filter((entry) => entry.completedChats > 0)) {
    const key = keyFor(row.utcDate);
    if (!counts.has(key)) counts.set(key, new Set());
    counts.get(key).add(row.userId);
  }
  return [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([periodStart, users]) => ({ periodStart, activeUsers: users.size }));
}

const records = [
  { userId: 'alice', utcDate: '2026-01-04', completedChats: 8 },
  { userId: 'alice', utcDate: '2026-01-05', completedChats: 3 },
  { userId: 'alice', utcDate: '2026-01-06', completedChats: 5 },
  { userId: 'bob', utcDate: '2026-01-05', completedChats: 1 },
  { userId: 'alice', utcDate: '2026-02-01', completedChats: 2 },
  { userId: 'inactive', utcDate: '2026-02-01', completedChats: 0 },
];

test('daily, weekly, monthly, and all-time buckets count distinct successful users', () => {
  assert.deepEqual(aggregate(records, 'daily'), [
    { periodStart: '2026-01-04', activeUsers: 1 },
    { periodStart: '2026-01-05', activeUsers: 2 },
    { periodStart: '2026-01-06', activeUsers: 1 },
    { periodStart: '2026-02-01', activeUsers: 1 },
  ]);
  assert.deepEqual(aggregate(records, 'weekly'), [
    { periodStart: '2025-12-29', activeUsers: 1 },
    { periodStart: '2026-01-05', activeUsers: 2 },
    { periodStart: '2026-01-26', activeUsers: 1 },
  ]);
  assert.deepEqual(aggregate(records, 'monthly'), [
    { periodStart: '2026-01-01', activeUsers: 2 },
    { periodStart: '2026-02-01', activeUsers: 1 },
  ]);
  assert.deepEqual(aggregate(records, 'all_time'), aggregate(records, 'monthly'));
});

test('UTC date boundaries group by the persisted UTC date, with Monday-start weeks', () => {
  const boundaryRows = [
    { userId: 'same', utcDate: '2026-03-01', completedChats: 1 },
    { userId: 'same', utcDate: '2026-03-02', completedChats: 1 },
  ];
  assert.deepEqual(aggregate(boundaryRows, 'daily'), [
    { periodStart: '2026-03-01', activeUsers: 1 }, { periodStart: '2026-03-02', activeUsers: 1 },
  ]);
  assert.deepEqual(aggregate(boundaryRows, 'weekly'), [
    { periodStart: '2026-02-23', activeUsers: 1 }, { periodStart: '2026-03-02', activeUsers: 1 },
  ]);
  assert.deepEqual(aggregate([], 'monthly'), []);
});

test('database aggregation is distinct-user based, successful-chat only, bounded, and service-role only', () => {
  assert.match(sql, /count\(distinct user_id\)::integer/i);
  assert.match(sql, /completed_chats > 0 and utc_date >= v_start and utc_date < v_end/i);
  assert.match(sql, /date_trunc\('week', utc_date::timestamp\)/i);
  assert.match(sql, /date_trunc\('month', utc_date::timestamp\)/i);
  assert.match(sql, /v_today date := \(now\(\) at time zone 'UTC'\)::date/i);
  assert.match(sql, /v_today - 29/);
  assert.match(sql, /v_today - 357/);
  assert.match(sql, /v_today - interval '35 months'/);
  assert.match(sql, /min\(utc_date\)/i);
  assert.match(sql, /primary key|daily_chat_usage_utc_date_user_idx/i);
  assert.match(sql, /revoke all on function public\.admin_active_users_trend\(text\) from public, anon, authenticated/i);
  assert.match(sql, /grant execute on function public\.admin_active_users_trend\(text\) to service_role/i);
  assert.doesNotMatch(sql, /user_id.{0,80}jsonb_build_object|jsonb_build_object.{0,80}user_id/i);
});

test('period selector immediately requests the selected trend and redraws the chart', () => {
  assert.match(ui, /onchange="activeTrendPeriod=this\.value;loadActiveUsersTrend\(\)"/);
  assert.match(ui, /active-users-trend\?period='\+encodeURIComponent\(period\)/);
  assert.match(ui, /activeTrendData=x;activeTrendError=''/);
  assert.match(ui, /if\(current==='overview'\)render\(\)/);
  for (const label of ['Daily', 'Weekly', 'Monthly', 'All Time']) assert.ok(ui.includes(`['${label === 'All Time' ? 'all_time' : label.toLowerCase()}','${label}']`));
});

test('trend SVG uses finite bounded coordinates for every selector, sparse data, and zero counts', () => {
  const start = ui.indexOf('function activeUsersTrendChart(){');
  const end = ui.indexOf('function bindActiveUsersTooltip(root){', start);
  const renderer = ui.slice(start, end);
  const escape = (value) => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  for (const period of ['daily', 'weekly', 'monthly', 'all_time']) {
    const context = {
      activeTrendData: { data: [
        { periodStart: '2026-01-01', activeUsers: 0 },
        { periodStart: '2026-01-02', activeUsers: 12 },
        { periodStart: '2026-01-03', activeUsers: 0 },
      ] }, activeTrendPeriod: period, activeTrendLoading: false, activeTrendError: '',
      esc: escape, fmt: (value) => Number(value).toLocaleString('en-US'), btn: () => '',
    };
    const html = vm.runInNewContext(`${renderer}; activeUsersTrendChart()`, context);
    assert.equal((html.match(/<svg /g) || []).length, 1);
    assert.equal((html.match(/class="active-users-point"/g) || []).length, 3);
    assert.match(html, /clipPath id="active-users-plot-clip"/);
    assert.match(html, /class="active-users-tooltip" role="status" hidden/);
    assert.doesNotMatch(html, /NaN|Infinity/);
    const path = /class="chart-line active-users-line" d="([^"]*)"/.exec(html)?.[1] || '';
    assert.match(path, /^M /);
    const coordinates = path.match(/-?\d+(?:\.\d+)?/g).map(Number);
    assert.ok(coordinates.every(Number.isFinite));
    for (let index = 0; index < coordinates.length; index += 2) {
      assert.ok(coordinates[index] >= 8 && coordinates[index] <= 792, `${period} x coordinate stays inside plot`);
      assert.ok(coordinates[index + 1] >= 20 && coordinates[index + 1] <= 168, `${period} y coordinate stays inside plot`);
    }
  }
});

test('single-point, all-zero, and empty datasets render without stray line segments', () => {
  const start = ui.indexOf('function activeUsersTrendChart(){');
  const end = ui.indexOf('function bindActiveUsersTooltip(root){', start);
  const renderer = ui.slice(start, end);
  const escape = (value) => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const render = (data) => vm.runInNewContext(`${renderer}; activeUsersTrendChart()`, {
    activeTrendData: { data }, activeTrendPeriod: 'daily', activeTrendLoading: false, activeTrendError: '',
    esc: escape, fmt: (value) => String(value), btn: () => '',
  });
  const one = render([{ periodStart: '2026-05-01', activeUsers: 4 }]);
  assert.match(one, /class="chart-line active-users-line" d=""/);
  assert.match(one, /data-plot-x="400"/);
  const zero = render([{ periodStart: '2026-05-01', activeUsers: 0 }, { periodStart: '2026-05-02', activeUsers: 0 }]);
  assert.doesNotMatch(zero, /NaN|Infinity/);
  assert.match(zero, /M 8 168/);
  assert.match(render([]), /No successful chat activity is available/);
});

test('tooltip only opens on a point, shows its exact period/count, stays inside the chart, and hides on leave', () => {
  const start = ui.indexOf('function bindActiveUsersTooltip(root){');
  const end = ui.indexOf('function activeUsersTrendCard(){', start);
  const handlers = {};
  const tooltip = { hidden: true, textContent: '', style: {}, offsetWidth: 180, offsetHeight: 32 };
  const svg = { getBoundingClientRect: () => ({ left: 100, top: 80, width: 240, height: 190 }) };
  const chart = {
    clientWidth: 200, clientHeight: 150,
    getBoundingClientRect: () => ({ left: 80, top: 70, width: 200, height: 150 }),
    querySelector: (selector) => selector === 'svg' ? svg : tooltip,
    addEventListener: (name, handler) => { handlers[name] = handler; },
  };
  const point = { dataset: { plotX: '792', plotY: '20', periodName: 'Weekly', periodStart: 'Week of 2026-11-02', activeUsers: '17' }, contains: () => false };
  const eventTarget = { closest: (selector) => selector === '.active-users-point' ? point : null };
  const bind = vm.runInNewContext(ui.slice(start, end) + '\nbindActiveUsersTooltip', { fmt: (value) => Number(value).toLocaleString('en-US') });
  bind({ querySelector: () => chart });

  handlers.pointerover({ target: { closest: () => null } });
  assert.equal(tooltip.hidden, true, 'hovering outside a point does not show the tooltip');
  handlers.pointerover({ target: eventTarget });
  assert.equal(tooltip.hidden, false);
  assert.equal(tooltip.textContent, 'Weekly · Week of 2026-11-02 UTC: 17 unique active users');
  assert.ok(Number.parseFloat(tooltip.style.left) >= 0 && Number.parseFloat(tooltip.style.left) + tooltip.offsetWidth <= chart.clientWidth);
  assert.ok(Number.parseFloat(tooltip.style.top) >= 0 && Number.parseFloat(tooltip.style.top) + tooltip.offsetHeight <= chart.clientHeight);
  handlers.pointerout({ target: eventTarget, relatedTarget: null });
  assert.equal(tooltip.hidden, true, 'leaving a point hides the tooltip');
});

Module._resolveFilename = function (specifier, ...args) {
  return originalResolve.call(this, specifier.startsWith('@/') ? path.join(root, 'src', specifier.slice(2)) + '.ts' : specifier, ...args);
};
Module._load = function (specifier, ...args) {
  if (specifier === 'server-only') return {};
  if (specifier === '@/lib/admin/auth') return {
    getManagementContext: async () => authorized ? { userId: 'admin', role: 'super_admin' } : null,
    adminRpc: async (name, values) => { rpcCalls.push([name, values]); return rpcResult; },
    noStoreHeaders: () => ({ 'Cache-Control': 'no-store' }),
  };
  if (specifier === '@/lib/admin/operations-reporting') return { isOperationsReportingEnabled: () => true };
  return originalLoad.call(this, specifier, ...args);
};
require.extensions['.ts'] = (module, filename) => {
  const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } });
  module._compile(compiled.outputText, filename);
};
const route = require('../src/app/api/admin/operations/active-users-trend/route.ts').GET;

test('trend endpoint requires staff, validates periods, handles empty history, and returns aggregate data only', async (t) => {
  t.after(() => {
    Module._resolveFilename = originalResolve;
    Module._load = originalLoad;
    require.extensions['.ts'] = originalTsLoader;
    delete require.cache[require.resolve('../src/app/api/admin/operations/active-users-trend/route.ts')];
  });
  const unauthorized = await route(new Request('http://localhost/api/admin/operations/active-users-trend?period=daily'));
  assert.equal(unauthorized.status, 403);
  assert.equal(rpcCalls.length, 0);

  authorized = true;
  const invalid = await route(new Request('http://localhost/api/admin/operations/active-users-trend?period=quarterly'));
  assert.equal(invalid.status, 400);
  assert.equal(rpcCalls.length, 0);

  for (const period of ['daily', 'weekly', 'monthly', 'all_time']) {
    rpcResult = { period, interval: period === 'all_time' ? 'monthly' : period, data: [{ periodStart: '2026-01-01', activeUsers: 2 }] };
    const response = await route(new Request(`http://localhost/api/admin/operations/active-users-trend?period=${period}`));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), rpcResult);
  }
  assert.deepEqual(rpcCalls.map((call) => call[1].p_period), ['daily', 'weekly', 'monthly', 'all_time']);

  rpcResult = { period: 'daily', interval: 'daily', data: [] };
  const empty = await route(new Request('http://localhost/api/admin/operations/active-users-trend?period=daily'));
  assert.deepEqual(await empty.json(), rpcResult);
  assert.equal(JSON.stringify(rpcResult).includes('userId'), false);
});
