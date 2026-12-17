// Every export shows a preview first: Cancel or "Confirm and download", and only the download is written in the history.
// Test database only. Usage: node e2e/export-preview.mjs [screenshot-dir]
import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { B, H, call, loginAll, makeApproved, pay, today } from './payment-helpers.mjs';

const OUT = process.argv[2] ?? path.join(os.tmpdir(), 'reimsys-export-shots');
fs.mkdirSync(OUT, { recursive: true });
let failed = 0;
const ok = (name, cond, extra = '') => { console.log(cond ? '  ok  ' : '  FAIL', name, cond ? '' : extra); if (!cond) failed++; };
const U = await loginAll();
const get = (c, p) => fetch(`${B}${p}`, { headers: H(c, false) });
const exportedCount = async (action) => !action ? 0 : (await call(U.admin, 'GET', `/audit?action=${action}&pageSize=1`)).d.total;
const stamp = String(Date.now()).slice(-6);

console.log('\nThe server side');
const r1 = await makeApproved(U, 'ana', `Preview one ${stamp}`, 410.5);
const r2 = await makeApproved(U, 'mark', `Preview two ${stamp}`, 99);
await makeApproved(U, 'ana', `Left out of it ${Date.now()}`, 5);
await pay(U.rica, [r1], { method: 'E-wallet' });
await pay(U.rica, [r2], { amounts: { [r2.id]: 90 }, reasons: { [r2.id]: 'Short on purpose' }, paidOn: today() });

const beforeR = await exportedCount('receipt.exported'), beforeP = await exportedCount('payment.exported');
const pr = await call(U.admin, 'GET', `/receipts/export/preview?format=csv&q=${stamp}`);
ok('the receipts preview answers', pr.s === 200, JSON.stringify(pr.d));
ok('it counts only the rows the filters match', pr.d.count === 2 && pr.d.found === 2 && !pr.d.capped, JSON.stringify(pr.d));
ok('it adds up the amounts', pr.d.total === 509.5 && pr.d.totalLabel === 'Gross total', JSON.stringify(pr.d.total));
ok('it names the file and its type', pr.d.format === 'CSV' && /^receipts-\d{4}-\d{2}-\d{2}\.csv$/.test(pr.d.filename), pr.d.filename);
ok('it shows the main columns with the rows', pr.d.columns.includes('Reference') && pr.d.rows.length === 2 && pr.d.rows.every((r) => r.length === pr.d.columns.length));
ok('it says how many columns the file has', pr.d.columnCount > pr.d.columns.length);
const file = await (await get(U.admin, `/receipts/export?format=csv&q=${stamp}`)).text();
const fileRows = file.replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean).length - 1;
ok('the file has exactly the rows that were previewed', fileRows === pr.d.count, `${fileRows} vs ${pr.d.count}`);
ok('previewing wrote nothing in the history, downloading did', (await exportedCount('receipt.exported')) === beforeR + 1);
const prx = await call(U.admin, 'GET', `/receipts/export/preview?format=xlsx&q=${stamp}`);
ok('Excel is named as Excel', prx.d.format === 'XLSX' && prx.d.filename.endsWith('.xlsx'));
const none = await call(U.admin, 'GET', `/receipts/export/preview?q=nothing-matches-${stamp}`);
ok('no match gives zero rows and a zero total', none.s === 200 && none.d.count === 0 && none.d.total === 0 && none.d.rows.length === 0);
ok('a bad filter is refused like the file is', (await call(U.admin, 'GET', '/receipts/export/preview?status=nonsense')).s === 400);
ok('people see only what they may see (a Med Ref sees none of the other one)', (await call(U.ana, 'GET', `/receipts/export/preview?q=${stamp}`)).d.count === 1);
ok('signed-out people are turned away', (await fetch(`${B}/receipts/export/preview`)).status === 401);

const pp = await call(U.rica, 'GET', `/payments/export/preview?format=csv&from=${today()}&to=${today()}`);
ok('the payments preview counts, adds up what was paid, and shows the payment columns', pp.s === 200 && pp.d.count >= 2 && pp.d.totalLabel === 'Total paid' && pp.d.columns.includes('Payment no.') && pp.d.total >= 500.5, JSON.stringify(pp.d).slice(0, 300));
const ppx = await call(U.rica, 'GET', `/payments/export/preview?format=xlsx&from=${today()}&to=${today()}`);
ok('and says Excel when asked', ppx.d.format === 'XLSX' && ppx.d.filename.endsWith('.xlsx'));
const ppn = await call(U.rica, 'GET', '/payments/export/preview?from=2001-01-01&to=2001-01-02');
ok('a period with no payments is empty', ppn.d.count === 0 && ppn.d.total === 0);
ok('a Med Ref cannot preview payments', (await call(U.ana, 'GET', `/payments/export/preview?from=${today()}&to=${today()}`)).s === 403);
ok('dates are required', (await call(U.rica, 'GET', '/payments/export/preview')).s === 400);
ok('a backwards period is refused', (await call(U.rica, 'GET', `/payments/export/preview?from=${today()}&to=2001-01-01`)).s === 400);
ok('a made-up date is refused', (await call(U.rica, 'GET', '/payments/export/preview?from=2026-13-45&to=2026-14-01')).s === 400);
ok('previewing payments wrote nothing in the history', (await exportedCount('payment.exported')) === beforeP);

const pa = await call(U.admin, 'GET', '/audit/export/preview?q=exported');
ok('the audit preview works and has no total', pa.s === 200 && pa.d.count > 0 && pa.d.total === null && pa.d.columns.includes('Person'), JSON.stringify(pa.d).slice(0, 200));
ok('a bad date is refused', (await call(U.admin, 'GET', '/audit/export/preview?from=2026-02-30')).s === 400);
ok('only people who may read the history can preview it', (await call(U.ana, 'GET', '/audit/export/preview')).s === 403);

console.log('\nOn the screen');
const browser = await chromium.launch({ channel: 'chrome' });
const errors = [];
async function open(email, size = { width: 1280, height: 820 }) {
  const ctx = await browser.newContext({ viewport: size, acceptDownloads: true, baseURL: process.env.WEB ?? 'http://localhost:5173' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/');
  await page.fill('input[type=email]', email);
  await page.fill('input[type=password]', 'Reimsys#2026');
  await page.click('button[type=submit]');
  await page.waitForSelector('.shell');
  return page;
}
const modal = (p) => p.locator('.modal');
async function previewThenCancelThenConfirm(p, label, trigger, expectName, history) {
  const before = await exportedCount(history);
  let downloads = 0;
  p.on('download', () => { downloads++; });
  await p.click(trigger);
  await modal(p).locator('[data-testid=export-preview]').waitFor({ timeout: 15_000 });
  ok(`${label}: the preview opens and asks to confirm`, await modal(p).locator('[data-testid=export-confirm]').isVisible());
  ok(`${label}: only Cancel and Confirm are offered`, (await modal(p).locator('button').allInnerTexts()).map((t) => t.trim()).join('|') === 'Cancel|Confirm and download', (await modal(p).locator('button').allInnerTexts()).join('|'));
  const fit = await p.evaluate(() => { const t = document.querySelector('.xp-scroll'); return t ? t.scrollWidth - t.clientWidth : 0; });
  ok(`${label}: every column fits without scrolling sideways`, fit <= 1, String(fit));
  ok(`${label}: it names the file`, (await modal(p).innerText()).includes(expectName));
  await p.screenshot({ path: path.join(OUT, `${label.replace(/\W+/g, '-')}.png`) });
  await p.click('[data-testid=export-cancel]');
  await p.waitForTimeout(600);
  ok(`${label}: Cancel closes it and downloads nothing`, (await modal(p).count()) === 0 && downloads === 0);
  ok(`${label}: and nothing is in the history`, !history || (await exportedCount(history)) === before);
  await p.click(trigger);
  await modal(p).locator('[data-testid=export-confirm]').waitFor({ timeout: 15_000 });
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('[data-testid=export-confirm]')]);
  const f = path.join(OUT, dl.suggestedFilename());
  await dl.saveAs(f);
  await p.waitForTimeout(500);
  ok(`${label}: Confirm downloads the file and closes the window`, fs.statSync(f).size > 0 && (await modal(p).count()) === 0, dl.suggestedFilename());
  ok(`${label}: the download is in the history`, !history || (await exportedCount(history)) === before + 1);
  return f;
}

const admin = await open('admin@example.com');
await admin.goto('/receipts');
await admin.waitForSelector('[data-testid=export-receipts]');
const xf = await previewThenCancelThenConfirm(admin, 'Receipts list', '[data-testid=export-receipts]', '.xlsx', 'receipt.exported');
ok('the receipts file is a real Excel file', fs.readFileSync(xf).subarray(0, 2).toString() === 'PK');

const batchId = r1.batch?.id ?? (await call(U.admin, 'GET', `/receipts/${r1.id}`)).d.receipt.batch?.id;
if (batchId) {
  await admin.goto(`/batches/${batchId}`);
  await admin.waitForSelector('[data-testid=export-batch]');
  await previewThenCancelThenConfirm(admin, 'Batch page', '[data-testid=export-batch]', '.xlsx', 'receipt.exported');
} else ok('the batch of the test receipt is found', false);

await admin.goto('/audit');
await admin.waitForSelector('[data-testid=export-audit]');
// The history page's filters sit in a folded group on a phone; on this screen the button is in view.
// Reading the history is not itself written in the history (as before), so there is no entry to look for.
const cf = await previewThenCancelThenConfirm(admin, 'Audit log', '[data-testid=export-audit]', '.csv', null);
ok('the audit file has its header', fs.readFileSync(cf, 'utf8').includes('Time,Person'));

console.log('\nThe preview matches the filters on screen');
await admin.goto('/receipts');
await admin.waitForSelector('[data-testid=export-receipts]');
await admin.fill('input[aria-label="Search receipts"]', stamp);
await admin.waitForTimeout(1000);
await admin.click('[data-testid=export-receipts]');
await admin.waitForSelector('[data-testid=export-count]');
ok('searching narrows what the preview counts', (await admin.locator('[data-testid=export-count]').innerText()).trim() === '2', await admin.locator('[data-testid=export-count]').innerText());
ok('and the total is the sum of those two', (await admin.locator('[data-testid=export-total]').innerText()).includes('509.50'));
await admin.keyboard.press('Escape');
await admin.waitForTimeout(400);
ok('Escape closes it', (await modal(admin).count()) === 0);
await admin.fill('input[aria-label="Search receipts"]', `nothing-matches-${stamp}`);
await admin.waitForTimeout(1000);
await admin.click('[data-testid=export-receipts]');
await admin.waitForSelector('[data-testid=export-empty]');
ok('nothing to export is said plainly', true);
await admin.click('[data-testid=export-cancel]');

const rica = await open('accounting@example.com');
await rica.goto('/pay');
await rica.locator('summary:has-text("Export payments")').click();
await rica.waitForSelector('[data-testid=export-payments-xlsx]');
for (const [id, label, name, kind] of [['export-payments-xlsx', 'Payments Excel', '.xlsx', 'XLSX'], ['export-payments-csv', 'Payments CSV', '.csv', 'CSV']]) {
  const f = await previewThenCancelThenConfirm(rica, label, `[data-testid=${id}]`, name, 'payment.exported');
  ok(`${label}: the file is the right kind`, kind === 'XLSX' ? fs.readFileSync(f).subarray(0, 2).toString() === 'PK' : fs.readFileSync(f, 'utf8').includes('Payment no.'));
}
await rica.click('[data-testid=export-payments-csv]');
await rica.waitForSelector('[data-testid=export-total]');
ok('the payments preview shows what was paid', (await rica.locator('[data-testid=export-total]').innerText()).includes('₱'));
await rica.click('[data-testid=export-cancel]');
await rica.fill('details input[type=date] >> nth=0', '2099-01-01');
ok('a backwards period keeps both export buttons off', await rica.locator('[data-testid=export-payments-csv]').isDisabled());

console.log('\nWhen the file cannot be made');
await admin.goto('/receipts');
await admin.waitForSelector('[data-testid=export-receipts]');
await admin.waitForTimeout(600);
await admin.click('[data-testid=export-receipts]');
await admin.waitForSelector('[data-testid=export-confirm]');
await admin.route(/\/api\/receipts\/export\?/, (r) => r.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: { code: 'FORBIDDEN', message: 'You are not allowed to export that.' } }) }));
let sawDownload = false; admin.once('download', () => { sawDownload = true; });
await admin.click('[data-testid=export-confirm]');
await admin.waitForSelector('[data-testid=export-failed]', { timeout: 10_000 });
ok('a refused download says why, in the pop-up, and saves nothing', (await admin.locator('[data-testid=export-failed]').innerText()).includes('not allowed') && !sawDownload);
ok('and the window stays open so it can be cancelled or tried again', (await modal(admin).count()) === 1 && !(await admin.locator('[data-testid=export-confirm]').isDisabled()));
await admin.unroute(/\/api\/receipts\/export\?/);
await admin.click('[data-testid=export-cancel]');

console.log('\nThe Reports page asks before it makes a report');
const rp = await call(U.admin, 'GET', `/reports/preview?from=${today()}&to=${today()}`);
ok('the report preview lists the first records', rp.s === 200 && rp.d.count >= 3 && rp.d.sample.length === Math.min(10, rp.d.count) && rp.d.sample.every((r) => r.refNo && r.payee), JSON.stringify(rp.d).slice(0, 300));
const markId = (await call(U.admin, 'GET', '/receipts/encoders')).d.people.find((p) => p.name === 'Mark Dela Cruz').id;
const asAna = await call(U.ana, 'GET', `/reports/preview?from=${today()}&to=${today()}&encoderId=${markId}`);
ok('a Med Ref cannot see another person\'s records in it', asAna.s === 200 && asAna.d.count === 0 && asAna.d.sample.length === 0, JSON.stringify(asAna.d));
const reportsBefore = async () => (await call(U.admin, 'GET', '/reports')).d.reports.length;
await admin.goto('/reports');
await admin.waitForSelector('input[type=date]');
await admin.locator('input[type=date]').nth(0).fill(today());
await admin.locator('input[type=date]').nth(1).fill(today());
await admin.waitForSelector('[data-testid=report-generate]:not([disabled])');
await admin.waitForTimeout(800);
const rb = await reportsBefore();
await admin.click('[data-testid=report-generate]');
await admin.waitForSelector('[data-testid=report-count]');
ok('Generate opens the pop-up with the record count', Number((await admin.locator('[data-testid=report-count]').innerText()).replace(/,/g, '')) === rp.d.count);
ok('only Cancel and Confirm and generate are offered', (await modal(admin).locator('button').allInnerTexts()).map((t) => t.trim()).join('|') === 'Cancel|Confirm and generate');
ok('it shows the records and the totals', (await modal(admin).innerText()).includes('Gross total') && (await modal(admin).locator('.xp tbody tr').count()) === Math.min(10, rp.d.count));
const fitR = await admin.evaluate(() => { const t = document.querySelector('.xp-scroll'); return t ? t.scrollWidth - t.clientWidth : 0; });
ok('every column fits without scrolling sideways', fitR <= 1, String(fitR));
await admin.screenshot({ path: path.join(OUT, 'report-confirm.png') });
await admin.click('[data-testid=report-cancel]');
await admin.waitForTimeout(800);
ok('Cancel closes it and makes no report', (await modal(admin).count()) === 0 && (await reportsBefore()) === rb);
await admin.click('[data-testid=report-generate]');
await admin.waitForSelector('[data-testid=report-confirm]');
const [rdl] = await Promise.all([admin.waitForEvent('download', { timeout: 30_000 }), admin.click('[data-testid=report-confirm]')]);
const rf = path.join(OUT, rdl.suggestedFilename()); await rdl.saveAs(rf);
ok('Confirm downloads the report by itself', /^liquidation-\d+.*\.pdf$/.test(rdl.suggestedFilename()) && fs.readFileSync(rf).subarray(0, 4).toString() === '%PDF', rdl.suggestedFilename());
await admin.waitForTimeout(600);
ok('the pop-up is closed and the page stays on Reports', (await modal(admin).count()) === 0 && /\/reports$/.test(admin.url()), admin.url());
ok('the report is in the list, ready', (await reportsBefore()) === rb + 1 && (await call(U.admin, 'GET', '/reports')).d.reports[0].status === 'ready');
const rep = (await call(U.admin, 'GET', '/reports')).d.reports[0];
ok('and its record count is what the pop-up showed', rep.rowCount === rp.d.count, JSON.stringify(rep));
await admin.waitForSelector('.rep-row');
ok('it shows under Past reports on the screen', (await admin.locator('.rep-row').count()) >= 1);

console.log('\nOn a phone');
const phone = await open('admin@example.com', { width: 375, height: 700 });
await phone.goto('/receipts');
await phone.waitForSelector('[data-testid=export-receipts]');
await phone.click('[data-testid=export-receipts]');
await phone.waitForSelector('[data-testid=export-confirm]');
await phone.screenshot({ path: path.join(OUT, 'phone-preview.png') });
const wide = await phone.evaluate(() => ({ page: document.documentElement.scrollWidth - innerWidth, modal: (() => { const m = document.querySelector('.modal'); return m ? m.scrollWidth - m.clientWidth : 0; })() }));
ok('the page does not scroll sideways with the preview open', wide.page <= 1, JSON.stringify(wide));
ok('the preview window itself does not scroll sideways (only its table does)', wide.modal <= 1, JSON.stringify(wide));
const box = await phone.locator('[data-testid=export-confirm]').boundingBox();
ok('the Confirm button is on the screen', !!box && box.x >= 0 && box.x + box.width <= 376 && box.y >= 0 && box.y + box.height <= 700, JSON.stringify(box));
await phone.click('[data-testid=export-cancel]');

ok('no page errors', errors.length === 0, errors.join(' | '));
await browser.close();
console.log(failed ? `\n${failed} check(s) failed` : '\nAll export preview checks passed');
process.exit(failed ? 1 : 0);
