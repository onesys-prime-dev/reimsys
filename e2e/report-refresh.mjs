// An administrator can make past reports again from today's data, under Access, Settings. Test database only. Usage: node e2e/report-refresh.mjs [screenshot-dir]
import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { B, H, call, login, loginAll, makeApproved, pay, today } from './payment-helpers.mjs';

const OUT = process.argv[2] ?? path.join(os.tmpdir(), 'reimsys-refresh-shots');
fs.mkdirSync(OUT, { recursive: true });
let failed = 0;
const ok = (n, c, x = '') => { console.log(c ? '  ok  ' : '  FAIL', n, c ? '' : x); if (!c) failed++; };
const U = await loginAll();
U.boss = await login('manager@example.com');
const wait = async (c, id) => { for (let i = 0; i < 40; i++) { const r = (await call(c, 'GET', '/reports')).d.reports.find((x) => x.id === id); if (r && r.status !== 'pending') return r; await new Promise((s) => setTimeout(s, 500)); } throw new Error('report never finished'); };
const rows = async (c, id) => (await call(c, 'GET', `/reports/${id}/data`)).d;
const stamp = String(Date.now()).slice(-5);
// other checks in the same run add receipts too, so what a report should hold is asked of the server each time
const holds = async (c, payment) => (await call(c, 'GET', `/reports/preview?from=${today()}&to=${today()}${payment ? `&payment=${payment}` : ''}`)).d;
const has = (d, ...payees) => payees.every((x) => d.rows.some((r) => r.payee.startsWith(x)));

console.log('\nA past report that was made with the old filters');
const a1 = await makeApproved(U, 'ana', `Refresh A ${stamp}`, 100);
const a2 = await makeApproved(U, 'ana', `Refresh B ${stamp}`, 200);
const m1 = await makeApproved(U, 'mark', `Refresh M ${stamp}`, 50);
await pay(U.rica, [a1]);
const range = { from: today(), to: today() };
const paidNow = await holds(U.ana, 'paid');
const made = await call(U.ana, 'POST', '/reports', { ...range, format: 'csv', payment: 'paid' });
const id = made.d.report.id;
const first = await wait(U.ana, id);
ok('the old report holds only the paid ones', first.rowCount === paidNow.count && first.total === paidNow.total, JSON.stringify([first, paidNow.count]));
const before = await rows(U.ana, id);
ok('and says it was filtered to paid', before.report.payment === 'paid');
ok('with the paid receipt in it and not the unpaid one', has(before, `Refresh A ${stamp}`) && !has(before, `Refresh B ${stamp}`));
await pay(U.rica, [a2]);
ok('the saved report does not move by itself', (await rows(U.ana, id)).rows.length === before.rows.length);

console.log('\nRefresh');
const r = await call(U.boss, 'POST', `/reports/${id}/refresh`);
ok('refresh is accepted', r.s === 202 && r.d.report.status === 'pending', JSON.stringify(r.d));
const again = await call(U.boss, 'POST', `/reports/${id}/refresh`);
ok('a second press while it is being made is refused', again.s === 409 || again.s === 202, String(again.s));
const done = await wait(U.ana, id);
ok('it finishes and keeps its number', done.id === id && done.status === 'ready', JSON.stringify(done));
const now = await rows(U.ana, id);
const whole = await holds(U.ana);
ok('it now holds both of her receipts, paid or not (the old Payment filter is gone)', has(now, `Refresh A ${stamp}`, `Refresh B ${stamp}`) && done.rowCount === whole.count && done.total === whole.total && now.report.payment === 'all', JSON.stringify([now.rows.length, done.rowCount, done.total, whole.count, whole.total]));
ok('and none of Mark\'s: it keeps what the requester may see', now.rows.every((x) => x.encoder === 'Ana Reyes'));
const file = await fetch(`${B}/reports/${id}/file`, { headers: H(U.ana, false) });
const csv = await file.text();
ok('the downloaded file is the new one', file.status === 200 && csv.includes(`Refresh A ${stamp}`) && csv.includes(`Refresh B ${stamp}`) && !csv.includes(`Refresh M ${stamp}`));
ok('it is written in the history', (await call(U.admin, 'GET', '/audit?action=report.refreshed&pageSize=5')).d.items.some((x) => x.entityId === String(id)));

console.log('\nWho may refresh');
ok('the Med Ref who made it cannot any more', (await call(U.ana, 'POST', `/reports/${id}/refresh`)).s === 403);
for (const [key, name] of [['mark', 'another Med Ref'], ['rica', 'Accounting'], ['liza', 'a Checker'], ['paolo', 'an Approver']]) {
  if (U[key]) ok(`${name} cannot`, (await call(U[key], 'POST', `/reports/${id}/refresh`)).s === 403);
}
ok('a report that does not exist is not found', (await call(U.boss, 'POST', '/reports/999999/refresh')).s === 404);
const viaAdmin = await call(U.admin, 'POST', `/reports/${id}/refresh`);
ok('the Super Admin can too, and it still only holds her receipts', viaAdmin.s === 202 && (await wait(U.admin, id)).rowCount === whole.count && (await rows(U.admin, id)).rows.every((x) => x.encoder === 'Ana Reyes'));
ok('signed-out people are turned away', (await fetch(`${B}/reports/${id}/refresh`, { method: 'POST', headers: { 'x-requested-with': 'reimsys' } })).status === 401);

console.log('\nOn the screen');
const browser = await chromium.launch({ channel: 'chrome' });
const errors = [];
const signIn = async (email, width, height) => {
  const ctx = await browser.newContext({ viewport: { width, height }, baseURL: process.env.WEB ?? 'http://localhost:5173' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/'); await page.fill('input[type=email]', email); await page.fill('input[type=password]', 'Reimsys#2026'); await page.click('button[type=submit]'); await page.waitForSelector('.shell');
  return page;
};
const openSettings = async (page) => { await page.goto('/access'); await page.click('[role=tab]:has-text("Settings")'); await page.waitForSelector('[data-testid=past-reports] .rep-row'); };
const count = async (c, rid) => (await call(c, 'GET', '/reports')).d.reports.find((x) => x.id === rid).rowCount;
const until = async (c, rid, want) => { let n; for (let i = 0; i < 40; i++) { n = await count(c, rid); if (n === want) break; await new Promise((s) => setTimeout(s, 500)); } return n; };

// two reports with a filter, then more data, then refresh from the settings
const mk = (await call(U.ana, 'POST', '/reports', { ...range, format: 'csv', payment: 'unpaid' })).d.report.id;
await wait(U.ana, mk);
const mk2 = (await call(U.mark, 'POST', '/reports', { ...range, format: 'csv', payment: 'paid' })).d.report.id;
await wait(U.mark, mk2);
await makeApproved(U, 'ana', `Refresh C ${stamp}`, 30);

const own = await signIn('ana.reyes@example.com', 1280, 820);
await own.goto('/reports'); await own.waitForSelector('.rep-row');
ok('the Reports page has no refresh button now', (await own.locator('[data-testid^=refresh-]').count()) === 0);
await own.goto(`/reports/${mk}`); await own.waitForSelector('tbody tr, .empty');
ok('nor has the page of one report', (await own.locator('[data-testid^=refresh-]').count()) === 0);

const p = await signIn('manager@example.com', 1280, 900);
await openSettings(p);
await p.locator('[data-testid=past-reports]').scrollIntoViewIfNeeded();
await p.screenshot({ path: path.join(OUT, 'settings.png') });
const stale = await count(U.boss, mk);
await p.click(`[data-testid=refresh-report-${mk}]`);
await p.waitForSelector('[data-testid=refresh-confirm]');
await p.screenshot({ path: path.join(OUT, 'ask.png') });
await p.click('[data-testid=refresh-cancel]');
await p.waitForTimeout(800);
ok('Cancel changes nothing', (await count(U.boss, mk)) === stale);
await p.click(`[data-testid=refresh-report-${mk}]`);
await p.click('[data-testid=refresh-confirm]');
const withC = (await holds(U.ana)).count;
const fresh = await until(U.boss, mk, withC);
ok('the button in the settings brings one report up to date', fresh === withC && fresh !== stale, `${stale} -> ${fresh}`);

await makeApproved(U, 'ana', `Refresh D ${stamp}`, 40);
await p.reload(); await openSettings(p);
const all = (await call(U.boss, 'GET', '/reports')).d.reports;
ok('Refresh all says how many', (await p.locator('[data-testid=refresh-all]').innerText()).includes(`(${all.length})`), await p.locator('[data-testid=refresh-all]').innerText());
await p.click('[data-testid=refresh-all]');
await p.waitForSelector('[data-testid=refresh-confirm]');
await p.screenshot({ path: path.join(OUT, 'ask-all.png') });
await p.click('[data-testid=refresh-confirm]');
const withD = (await holds(U.ana)).count;
ok('Refresh all brings them up to date', withD === withC + 1 && (await until(U.boss, mk, withD)) === withD && (await until(U.boss, id, withD)) === withD, JSON.stringify([await count(U.boss, mk), await count(U.boss, id)]));
for (const x of all) await wait(U.boss, x.id);
ok('every one is ready again', (await call(U.boss, 'GET', '/reports')).d.reports.every((x) => x.status === 'ready'));
ok('and each still holds only its own person\'s receipts', (await rows(U.boss, mk2)).rows.every((x) => x.encoder === 'Mark Dela Cruz'), JSON.stringify((await rows(U.boss, mk2)).rows.map((x) => x.encoder)));

const phone = await signIn('manager@example.com', 375, 700);
await openSettings(phone);
await phone.locator('[data-testid=past-reports]').scrollIntoViewIfNeeded();
await phone.screenshot({ path: path.join(OUT, 'phone.png') });
ok('no sideways scrolling on a phone', (await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 1);
ok('no page errors', errors.length === 0, errors.join(' | '));
await browser.close();
console.log(failed ? `\n${failed} check(s) failed` : '\nAll report refresh checks passed');
process.exit(failed ? 1 : 0);
