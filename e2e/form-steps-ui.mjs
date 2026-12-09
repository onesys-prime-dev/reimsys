// The step bar at the top of the receipt form is made of buttons. A new form lets the person go back to a step already visited (and forward again, up
// to the furthest one reached); an edited receipt opens any step. On a narrow window only the current step shows its name. Chrome.
// Needs the API and the web app running (WEB, API) and the seed applied. Usage: node e2e/form-steps-ui.mjs [screenshot-dir]
import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pastCode } from './form-helpers.mjs';
import { F, call, checker, loginAll, tag, today } from './payment-helpers.mjs';

const OUT = process.argv[2] ?? path.join(os.tmpdir(), 'reimsys-steps-shots');
fs.mkdirSync(OUT, { recursive: true });
const { ok, done } = checker();
const U = await loginAll();
const browser = await chromium.launch({ channel: 'chrome' });
const errors = [];

async function open(size, path0 = '/') {
  const ctx = await browser.newContext({ viewport: size, baseURL: process.env.WEB ?? 'http://localhost:5173' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && !/401|403|404|409/.test(m.text()) && errors.push(m.text()));
  await page.goto('/');
  await page.fill('input[type=email]', 'ana.reyes@example.com');
  await page.fill('input[type=password]', 'Reimsys#2026');
  await page.click('button[type=submit]');
  await page.waitForSelector('.shell');
  await page.goto(path0);
  await page.waitForSelector('.steps');
  return page;
}
const btn = (p, n) => p.locator('.steps li button').nth(n);
const states = (p) => p.locator('.steps li button').evaluateAll((bs) => bs.map((b) => !b.disabled));
const heading = (p) => p.locator('.steph').innerText();

/* ---- a new form ---- */
const p = await open({ width: 1280, height: 860 }, '/receipts/new');
ok('every step in the bar is a button', (await p.locator('.steps li button').count()) === (await p.locator('.steps li').count()) && (await p.locator('.steps li').count()) >= 4);
ok('on a new form only the first step can be tapped', JSON.stringify(await states(p)) === JSON.stringify([true, ...Array((await p.locator('.steps li').count()) - 1).fill(false)]));
ok('the current step is marked for screen readers', (await btn(p, 0).getAttribute('aria-current')) === 'step');
ok('a button says which step it is and its name', /^Step 1 of \d+: Reimbursement code$/.test(await btn(p, 0).getAttribute('aria-label')));
await pastCode(p);
ok('after Next, the step just left and the new one can be tapped, the later ones not', JSON.stringify((await states(p)).slice(0, 3)) === JSON.stringify([true, true, false]));
await p.getByRole('radio', { name: /^No/ }).first().click();
await p.click('button:has-text("Next")');
await p.waitForSelector('.steph:has-text("Invoice details")');
await p.getByLabel('Vendor complete name').fill('Steps test ' + tag);
await btn(p, 1).click();
ok('tapping an earlier step goes to it', /Reimbursement details/.test(await heading(p)));
ok('and the answer given there is still chosen', await p.getByRole('radio', { name: /^No/ }).first().isChecked());
ok('the step reached before can still be tapped from there', (await states(p))[2] === true);
await btn(p, 2).click();
ok('tapping a step already reached goes forward again', /Invoice details/.test(await heading(p)));
ok('what was typed is still there', (await p.getByLabel('Vendor complete name').inputValue()) === 'Steps test ' + tag);
const last = (await p.locator('.steps li').count()) - 1;
ok('a step not reached yet stays untappable', (await btn(p, last).isDisabled()));
await btn(p, 0).click();
ok('the first step opens too', /Reimbursement code/.test(await heading(p)));
ok('Next and Back still work after tapping steps', await (async () => { await p.click('.card button:has-text("Next")'); await p.waitForSelector('.steph:has-text("Reimbursement details")'); await p.click('.card button:has-text("Back")'); return /Reimbursement code/.test(await heading(p)); })());

/* ---- an edited receipt ---- */
const made = (await call(U.ana, 'POST', '/receipts', { payee: 'Steps edit ' + tag, receiptDate: today(), amount: 120, ...F })).d.receipt;
const e = await open({ width: 1280, height: 860 }, `/receipts/${made.id}/edit`);
const total = await e.locator('.steps li').count();
ok('on an edited receipt every step can be tapped', (await states(e)).every(Boolean));
await btn(e, total - 1).click();
ok('the last step opens straight away', /Proof and review/.test(await heading(e)) && (await e.locator('.drop').count()) > 0);
await btn(e, 2).click();
ok('and a step in the middle', /Invoice details|BIR-registered|Company check|VAT details|Reason/.test(await heading(e)));
ok('the answers of the receipt are shown there', (await e.getByLabel('Vendor complete name').count()) === 0 || (await e.getByLabel('Vendor complete name').inputValue()) === 'Steps edit ' + tag);

/* ---- clean up ---- */
await call(U.ana, 'DELETE', `/receipts/${made.id}`);

/* ---- questions added by a changed answer, and a change of form ---- */
const n = await open({ width: 1280, height: 860 }, '/receipts/new');
await pastCode(n);
await n.getByRole('radio', { name: /^No/ }).first().click();
await n.click('button:has-text("Next")');
await n.getByLabel('Vendor complete name').fill('Steps added ' + tag);
await n.getByLabel('Vendor complete address').fill('Test Street, Test City');
await n.getByLabel(/Amount paid to vendor/).fill('100');
await n.click('button:has-text("Next")');
await n.waitForSelector('.steph:has-text("Reason for spending")');
await btn(n, 1).click();
ok('before the answer changes, the steps already seen can be tapped', (await states(n)).slice(0, 4).every(Boolean));
await n.getByRole('radio', { name: /^Yes/ }).first().click();
const after = await states(n);
ok('a question added by the changed answer cannot be jumped over', after.length > 5 && JSON.stringify(after) === JSON.stringify(after.map((_, i) => i <= 1)));
await n.getByRole('radio', { name: /^No/ }).first().click();
ok('changing the answer back makes them tappable again', (await states(n)).slice(0, 4).every(Boolean));
await n.waitForSelector('[data-testid=draft-status]:has-text("All changes saved")');
await n.locator('.bnav a:visible, .side a:visible, nav a:visible').filter({ hasText: 'New receipt' }).first().click();
await n.waitForSelector('.steph:has-text("Reimbursement code")');
ok('pressing "New receipt" starts a form with only its first step tappable', JSON.stringify(await states(n)) === JSON.stringify((await states(n)).map((_, i) => i === 0)));
await n.locator('[data-testid=draft-list] .d-main', { hasText: 'Steps added ' + tag }).waitFor();
ok('the form just left is listed as unfinished at once', true);
await n.locator('[data-testid=draft-list] .d-main', { hasText: 'Steps added ' + tag }).locator('..').getByRole('link', { name: 'Continue' }).click();
await n.waitForSelector('[data-testid=draft-restored]');
const back = await states(n);
const now = await n.locator('.steps li.on button').getAttribute('aria-label');
ok('continuing the unfinished form lets the steps before its place be tapped', /Step 2 of/.test(now) && back[0] && back[1] || (console.log(now, JSON.stringify(back)), false));

/* ---- from editing a receipt to a new one ---- */
const other = (await call(U.ana, 'POST', '/receipts', { payee: 'Steps leave ' + tag, receiptDate: today(), amount: 130, ...F })).d.receipt;
const l = await open({ width: 1280, height: 860 }, `/receipts/${other.id}/edit`);
await btn(l, 2).click();
await l.locator('.bnav a:visible, .side a:visible, nav a:visible').filter({ hasText: 'New receipt' }).first().click();
await l.waitForURL(/receipts\/new/);
await l.waitForTimeout(1200);
ok('"New receipt" pressed while editing opens an empty form on its first step', /Reimbursement code|Reimbursement details/.test(await heading(l)) && (await states(l)).filter(Boolean).length === 1);
const leaked = (await call(U.ana, 'GET', '/form-drafts')).d.drafts.filter((d) => JSON.stringify(d).includes('Steps leave ' + tag) && d.receiptId === null);
ok('and nothing of the edited receipt is carried into it', leaked.length === 0 || (console.log(JSON.stringify(leaked)), false));
await call(U.ana, 'DELETE', `/receipts/${other.id}`);

/* ---- names in the bar are readable at every width ---- */
const full = (await call(U.ana, 'POST', '/receipts', { payee: 'Steps wide ' + tag, receiptDate: today(), amount: 112, ...F, birInvoice: true, invoiceUnderCompany: false, invoiceNo: 'ST-' + Date.now(), vendorTin: '123-456-789-00000', transactionType: 'product', vatType: 'vatable', vatableAmount: 100, vatAmount: 12, vatExemptAmount: 0, discountAmount: 0, withheld: false })).d;
if (!full.receipt) console.log(JSON.stringify(full));
for (const width of [1001, 1100, 1280, 1440, 1920]) {
  const w = await open({ width, height: 860 }, `/receipts/${full.receipt.id}/edit`);
  const names = await w.locator('.steps li em').evaluateAll((els) => els.filter((x) => getComputedStyle(x).display !== 'none').map((x) => ({ cut: x.scrollWidth > x.clientWidth + 1, room: x.clientWidth, text: x.textContent })));
  console.log(`       ${width}px: ${names.length} names shown, cut: ${names.filter((x) => x.cut).length}, narrowest ${Math.min(...names.map((x) => x.room))}px`);
  ok(`${width}px: with seven steps or more, only the current name shows, and in full`, names.length === 1 && !names[0].cut);
  await w.screenshot({ path: path.join(OUT, `steps-${width}.png`), clip: { x: 0, y: 0, width, height: 420 } });
  await w.context().close();
}
await call(U.ana, 'DELETE', `/receipts/${full.receipt.id}`);

/* ---- narrow windows ---- */
for (const [name, size] of [['tablet', { width: 820, height: 1100 }], ['phone', { width: 390, height: 800 }]]) {
  const s = await open(size, '/receipts/new');
  await pastCode(s);
  await s.getByRole('radio', { name: /^No/ }).first().click();
  await s.click('button:has-text("Next")');
  await s.waitForSelector('.steph:has-text("Invoice details")');
  const shown = await s.locator('.steps li em').evaluateAll((els) => els.map((x) => getComputedStyle(x).display !== 'none'));
  ok(`${name}: only the current step shows its name`, shown.filter(Boolean).length === 1 && shown[2] === true);
  const cut = await s.locator('.steps li.on em').evaluate((x) => x.scrollWidth > x.clientWidth + 1);
  ok(`${name}: the current name is not cut off`, !cut);
  const inView = await s.locator('.steps li.on').evaluate((x) => { const r = x.getBoundingClientRect(); return r.left >= -1 && r.right <= window.innerWidth + 1; });
  ok(`${name}: the current step is in view`, inView);
  const tall = await s.locator('.steps li button').evaluateAll((bs) => bs.every((b) => b.getBoundingClientRect().height >= 40 && b.getBoundingClientRect().width >= 40));
  ok(`${name}: each step is big enough to tap`, tall);
  ok(`${name}: the page does not scroll sideways`, await s.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await btn(s, 1).click();
  ok(`${name}: tapping an earlier step works`, /Reimbursement details/.test(await heading(s)));
  await s.screenshot({ path: path.join(OUT, `steps-${name}.png`) });
}

ok('no errors in the browser', errors.length === 0 || (console.log(errors.slice(0, 5)), false));
await browser.close();
done();
