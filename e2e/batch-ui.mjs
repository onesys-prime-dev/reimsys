// Drives each Med Ref's own batch in Chrome, on a computer and a phone: opening, "Open a new batch?" on submit, the warning and the
// request for an older receipt, the Admin's answer, closing, and what Accounting sees before and after. It closes the demo Med Ref's
// batch and deletes blocking drafts, so use it on a test database only.
// Needs the API (4000) and the web app (5173) running, and the seed applied. Usage: node e2e/batch-ui.mjs [screenshot-dir]
import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chooseCharge, fillQuickForm, pastCode } from './form-helpers.mjs';
import { B, F, H, PNG, call, closeBatch, daysAgo, loginAll, login, tag, today } from './payment-helpers.mjs';

const OUT = process.argv[2] ?? path.join(os.tmpdir(), 'reimsys-batch-shots');
fs.mkdirSync(OUT, { recursive: true });
const photo = path.join(OUT, `receipt-${Date.now()}.png`);
fs.writeFileSync(photo, Buffer.concat([PNG, Buffer.from(String(Date.now()))]));
const word = tag.split(' ').pop();

const U = await loginAll();
U.manager = await login('manager@example.com');
await closeBatch(U, 'ana');
const mine = async () => (await call(U.ana, 'GET', '/batches/mine')).d.open;
const receipt = async (id) => (await call(U.ana, 'GET', `/receipts/${id}`)).d.receipt;
const view = (c, r) => fetch(`${B}/receipts/${r.id}/evidence/${r.evidence[0].id}/file?mode=view`, { headers: H(c, false) });
async function draft(name, amount, receiptDate = today()) {
  const r = (await call(U.ana, 'POST', '/receipts', { payee: `${name} ${tag}`, receiptDate, amount, ...F })).d.receipt;
  const f = new FormData();
  f.append('files', new Blob([Buffer.concat([PNG, Buffer.from(name + tag + Math.random())])], { type: 'image/png' }), 'receipt.png');
  return (await (await fetch(`${B}/receipts/${r.id}/evidence`, { method: 'POST', headers: H(U.ana, false), body: f })).json()).receipt;
}

const browser = await chromium.launch({ channel: 'chrome' });
let failed = 0;
const ok = (name, cond, extra = '') => { console.log(cond ? '  ok  ' : '  FAIL', name, cond ? '' : extra); if (!cond) failed++; };
const pages = [];
async function open(email, size = { width: 1280, height: 820 }, scheme = 'light') {
  const ctx = await browser.newContext({ viewport: size, colorScheme: scheme, baseURL: process.env.WEB ?? 'http://localhost:5173' });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && !/401|403|404|409/.test(m.text()) && page.errors.push(m.text()));
  await page.goto('/');
  await page.fill('input[type=email]', email);
  await page.fill('input[type=password]', 'Reimsys#2026');
  await page.click('button[type=submit]');
  await page.waitForSelector('.shell');
  pages.push({ email, page });
  return page;
}
const shot = (page, name) => page.screenshot({ path: path.join(OUT, name + '.png'), fullPage: true });
const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const sees = (page, selector, timeout = 15_000) => page.locator(selector).first().waitFor({ timeout }).then(() => true, () => false);
const toastSays = (page, re) => page.waitForFunction((src) => [...document.querySelectorAll('.toast')].some((t) => new RegExp(src).test(t.textContent ?? '')), re.source, { timeout: 15_000 }).then(() => true, () => false);
const card = (page) => page.locator('[data-testid=my-batch]');
const idOf = (page) => Number(page.url().match(/(\d+)$/)[1]);

console.log('With no batch');
const ana = await open('ana.reyes@example.com');
await ana.waitForSelector('[data-testid=my-batch]');
ok('the dashboard says there is no open batch, with a button to open one', /No open batch/.test(await card(ana).innerText()) && (await ana.locator('[data-testid=open-batch]').count()) === 1);
ok('the menu has "My batch"', (await ana.locator('.side .nav >> text=My batch').count()) === 1);
await ana.goto('/receipts/new');
await ana.waitForSelector('[data-testid=batch-question]');
await sees(ana, '[data-testid=open-batch]');
ok('the first step says one opens on submit', /You have no open batch/.test(await ana.locator('[data-testid=batch-question]').innerText()));
await shot(ana, 'form-no-batch');
const vendor = `Opens a batch ${word}`;
await fillQuickForm(ana, { payee: vendor, amount: '150' });
await ana.setInputFiles('input[type=file][multiple]', photo);
ok('the review says a new batch opens', /Reimbursement code \(batch\)\s+New batch, opened when you submit/.test(await ana.locator('.review').innerText()), await ana.locator('.review').innerText());
await ana.click('button:has-text("Submit for checking")');
ok('submitting asks "Open a new batch?"', await sees(ana, '.modal:has-text("Open a new batch?")'));
await shot(ana, 'ask-open');
await ana.click('.modal button:has-text("Not yet")');
ok('"Not yet" opens nothing and stays on the form', (await mine()) === null && (await ana.locator('.review').count()) === 1);
await ana.click('button:has-text("Submit for checking")');
await ana.click('[data-testid=confirm-open-batch]');
await ana.waitForURL(/\/receipts\/\d+$/, { timeout: 15_000 });
const first = await receipt(idOf(ana));
const b = await mine();
ok('"Open and submit" does both', first.status === 'submitted' && first.batch?.id === b?.id, JSON.stringify([first.status, first.batch]));
ok('the receipt shows its batch', (await ana.locator('.dh .meta').innerText()).includes(`Batch ${b.code}`));

console.log('\nMy batch');
await ana.click('.side .nav >> text=My batch');
await ana.waitForSelector('[data-testid=my-batch]');
ok('shows the open batch, its count and total, and Close', (await card(ana).innerText()).includes(b.code) && /1 receipt · ₱150\.00/.test(await card(ana).innerText()) && (await ana.locator('[data-testid=close-batch]').count()) === 1);
ok('and lists it', await sees(ana, `[data-testid=batch-row]:has-text("${b.code}")`));
await shot(ana, 'my-batch');
await ana.goto(`/batches/${b.id}`);
ok('the batch page offers its owner "Add receipt"', await sees(ana, '[data-testid=add-receipt]'));
await ana.click('[data-testid=add-receipt]');
ok('and it opens a new receipt', await sees(ana, '[data-testid=batch-question]') && ana.url().endsWith('/receipts/new'));

console.log('\nAn older receipt');
await ana.goto('/receipts/new');
await ana.waitForSelector('[data-testid=batch-question]');
await sees(ana, `[data-testid=batch-question] b:has-text("${b.code}")`);
ok('the first step names the open batch and the first date it takes', (await ana.locator('[data-testid=batch-question]').innerText()).includes(b.code) && /or later/.test(await ana.locator('[data-testid=batch-question]').innerText()));
const oldVendor = `Older one ${word}`;
await pastCode(ana);
await ana.getByRole('radio', { name: /^No/ }).first().click();
await ana.click('.formbar button:has-text("Next")');
await ana.locator('.card input[type=date]').fill(daysAgo(5));
await ana.getByLabel('Vendor complete name').fill(oldVendor);
await ana.getByLabel('Vendor complete address').fill('Test Street, Test City');
await ana.getByLabel(/Amount paid to vendor/).fill('88');
ok('the date is marked as soon as it is typed, and Next is off', await sees(ana, '[data-testid=date-blocked]') && await ana.locator('.formbar button:has-text("Next")').isDisabled());
await shot(ana, 'form-old-date');
await ana.click('[data-testid=request-allow]');
await ana.fill('.modal textarea', 'Bought on a trip and found late');
await ana.click('.modal button:has-text("Use this reason")');
await ana.click('.formbar button:has-text("Next")');
await ana.getByLabel('Specific reason for spending').fill('Test receipt');
await chooseCharge(ana);
await ana.getByRole('radio', { name: /^Fuel/ }).first().click();
await ana.click('.formbar button:has-text("Next")');
await ana.setInputFiles('input[type=file][multiple]', photo);
await ana.click('button:has-text("Send to admin for approval")');
await ana.waitForURL(/\/receipts\/\d+$/, { timeout: 15_000 });
const oldId = idOf(ana);
ok('it is saved as a draft, not submitted', (await receipt(oldId)).status === 'draft');
ok('its page says it is waiting for an admin, with no Submit', await sees(ana, '[data-testid=request-pending]') && (await ana.locator('[data-testid=ask-accept]').count()) === 0 && (await ana.locator('.actionbar button:has-text("Submit for checking")').count()) === 0);
await shot(ana, 'request-waiting');

console.log('\nThe Admin answers');
const boss = await open('manager@example.com');
ok('the dashboard says a request is waiting', await sees(boss, '[data-testid=requests-callout]'));
await boss.goto('/batches');
ok('Batches lists it with the reason', await sees(boss, `[data-testid=request-row]:has-text("${oldVendor}")`) && /found late/.test(await boss.locator('[data-testid=batch-requests]').innerText()));
await shot(boss, 'admin-requests');
await boss.click(`[data-testid=request-row]:has-text("${oldVendor}")`);
ok('opening it shows the question with Accept and Do not accept', await sees(boss, '[data-testid=answer-request]') && await boss.locator('[data-testid=accept-request]').isVisible() && await boss.locator('[data-testid=reject-request]').isVisible());
ok('the Admin is offered nothing else on that draft', (await boss.locator('.actionbar button').count()) === 0 && (await boss.locator('.actionbar a:has-text("Edit")').count()) === 0);
await shot(boss, 'admin-answer');
await boss.click('[data-testid=reject-request]');
await boss.fill('.modal textarea', 'Please attach the clearer copy first');
await boss.click('.modal button:has-text("Do not accept")');
await boss.waitForURL('**/batches', { timeout: 15_000 });
ok('after saying no, the Admin is back on Batches', true);
await ana.reload();
ok('the Med Ref sees the answer and why, and may ask again', await sees(ana, '[data-testid=request-rejected]') && /clearer copy/.test(await ana.locator('[data-testid=request-rejected]').innerText()) && await ana.locator('[data-testid=ask-accept]').isVisible());
await ana.click('[data-testid=ask-accept]');
await ana.fill('.modal textarea', 'The clearer copy is attached now');
await ana.click('.modal button:has-text("Send request")');
await ana.waitForSelector('[data-testid=request-pending]');
await boss.goto(`/receipts/${oldId}`);
await boss.click('[data-testid=accept-request]');
ok('accepting submits it', await toastSays(boss, /Accepted/) && await sees(boss, '.dh .pill.late'));
ok('into the batch, marked accepted late', (await receipt(oldId)).batch?.id === b.id && /clearer copy/.test((await receipt(oldId)).batchLateNote));

console.log('\nChecked and approved while open');
for (const id of [first.id, oldId]) await view(U.liza, await receipt(id));
const liza = await open('liza.santos@example.com');
await liza.goto(`/batches/${b.id}`);
await liza.click('button:has-text("Check 2")');
await liza.click('.modal button.pri:has-text("Check")');
ok('the Checker checks them together', await toastSays(liza, /2 receipts checked/));
ok("nobody else is offered to add to a Med Ref's batch", (await liza.locator('[data-testid=add-receipt]').count()) === 0);
for (const id of [first.id, oldId]) await view(U.paolo, await receipt(id));
const paolo = await open('paolo.v@example.com');
await paolo.goto(`/batches/${b.id}`);
await paolo.click('button:has-text("Approve 2")');
await paolo.click('.modal button.pri:has-text("Approve")');
ok('the Approver approves them together', await toastSays(paolo, /2 receipts approved/));

console.log('\nAccounting waits for the close');
const rica = await open('accounting@example.com');
await rica.goto('/pay');
ok('Ready to pay says some are waiting for their batch to close', await sees(rica, '[data-testid=waiting-for-close]'));
await rica.goto(`/batches/${b.id}`);
await rica.waitForSelector('.dh h1');
ok('the batch page says it is paid after closing, with no Pay button', await sees(rica, '[data-testid=pay-after-close]') && (await rica.locator('.actionbar button:has-text("Pay ")').count()) === 0);
await shot(rica, 'accounting-open');
await rica.goto(`/receipts/${first.id}`);
ok('nor on the receipt', await sees(rica, '[data-testid=pay-after-close]') && (await rica.locator('.actionbar button:has-text("Mark as paid")').count()) === 0);

console.log('\nClosing');
const unsent = await draft('Unsent today', 12);
await ana.goto('/batches');
await ana.click('[data-testid=close-batch]');
await ana.click('[data-testid=confirm-close]');
ok('an unsubmitted draft stops it and is named', await sees(ana, '[data-testid=close-refused]') && (await ana.locator('[data-testid=close-refused]').innerText()).includes(unsent.refNo));
await shot(ana, 'close-refused');
await ana.click('.modal button:has-text("OK")');
await call(U.ana, 'DELETE', `/receipts/${unsent.id}`);
const stale = await draft('Still asking', 13, daysAgo(2));
await call(U.ana, 'POST', `/receipts/${stale.id}/late-request`, { reason: 'Waiting when the batch closes' });
await ana.click('[data-testid=close-batch]');
await ana.click('[data-testid=confirm-close]');
ok('a waiting request is warned about', await sees(ana, '[data-testid=close-requests]'));
await ana.click('[data-testid=confirm-close]');
ok('"Close anyway" closes it', await toastSays(ana, /is closed/) && (await mine()) === null);
ok('the card offers to open the next one', await sees(ana, '[data-testid=open-batch]'));
await rica.goto('/pay');
ok('now it is on Ready to pay', await sees(rica, `section[aria-label="Batches to pay"] >> text=${b.code}`));
await rica.goto(`/batches/${b.id}`);
ok('and the batch page offers Pay 2', await sees(rica, '.actionbar button:has-text("Pay 2")'));
await boss.goto(`/batches/${b.id}`);
ok('an Admin is offered Reopen', await sees(boss, '[data-testid=reopen-batch]'));
await ana.goto(`/batches/${b.id}`);
await ana.waitForSelector('.dh h1');
ok('a closed batch offers no "Add receipt"', (await ana.locator('[data-testid=add-receipt]').count()) === 0);
await ana.goto('/batches');

console.log('\nOpen button, and a receipt page that opens a batch');
await ana.click('[data-testid=open-batch]');
ok('Open batch opens one', await toastSays(ana, /is open/) && !!(await mine()));
await closeBatch(U, 'ana');
const d2 = await draft('From its page', 40);
await ana.goto(`/receipts/${d2.id}`);
await ana.click('.actionbar button:has-text("Submit for checking")');
ok('submitting from the receipt page also asks first', await sees(ana, '.modal:has-text("Open a new batch?")') && (await mine()) === null);
await ana.click('[data-testid=confirm-open-batch]');
ok('and then opens and submits', await toastSays(ana, /Submitted/) && (await receipt(d2.id)).batch?.id === (await mine())?.id);

console.log('\nOn a phone, light and dark');
for (const scheme of ['light', 'dark']) {
  // The theme is each person's own setting.
  for (const c of [U.ana, U.manager]) await call(c, 'PATCH', '/me/preferences', { theme: scheme });
  const phone = await open('ana.reyes@example.com', { width: 390, height: 844 }, scheme);
  await phone.waitForSelector('[data-testid=my-batch]');
  ok(`${scheme}: the dashboard fits`, await noSideScroll(phone));
  await shot(phone, `phone-${scheme}-dashboard`);
  await phone.goto('/batches');
  await phone.waitForSelector('[data-testid=batch-row]');
  ok(`${scheme}: My batch fits`, await noSideScroll(phone));
  await shot(phone, `phone-${scheme}-mybatch`);
  for (const width of [390, 360]) {
    await phone.setViewportSize({ width, height: 800 });
    await phone.goto(`/batches/${(await mine()).id}`);
    await phone.waitForSelector('[data-testid=add-receipt]');
    const boxes = await phone.locator('.actionbar .btn').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.width), e.scrollWidth <= e.clientWidth + 1]; }));
    ok(`${scheme}: the batch page fits at ${width}, its three buttons in one row with nothing cut off`, (await noSideScroll(phone)) && boxes.length === 3 && new Set(boxes.map((x) => x[0])).size === 1 && boxes.every((x) => x[1] >= 44 && x[2]), JSON.stringify(boxes));
    await phone.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const clear = await phone.evaluate(() => document.querySelector('.actionbar').getBoundingClientRect().top - document.querySelector('.page .tcard').getBoundingClientRect().bottom);
    ok(`${scheme}: at ${width} the bar does not cover the end of the list`, clear >= 0, String(clear));
    await shot(phone, `phone-${scheme}-batch-${width}`);
  }
  await phone.setViewportSize({ width: 390, height: 844 });
  await phone.goto(`/receipts/${stale.id}`);
  await phone.waitForSelector('[data-testid=ask-accept]');
  ok(`${scheme}: a blocked receipt fits`, await noSideScroll(phone));
  await shot(phone, `phone-${scheme}-blocked`);
  await phone.goto('/receipts/new');
  await phone.waitForSelector('[data-testid=batch-question]');
  ok(`${scheme}: the first step of the form fits`, await noSideScroll(phone));
  const bossPhone = await open('manager@example.com', { width: 390, height: 844 }, scheme);
  await bossPhone.goto('/batches');
  await bossPhone.waitForSelector('[data-testid=batch-row]');
  ok(`${scheme}: the Admin's Batches page fits`, await noSideScroll(bossPhone));
  await shot(bossPhone, `phone-${scheme}-admin`);
}

for (const c of [U.ana, U.manager]) await call(c, 'PATCH', '/me/preferences', { theme: 'light' });

// Tidy up the unfinished forms and drafts this run left.
const forms = (await call(U.ana, 'GET', '/form-drafts')).d.drafts;
for (const d of forms) if (!d.vendor || d.vendor.includes(word)) await call(U.ana, 'DELETE', `/form-drafts/${d.id}`);
await call(U.ana, 'DELETE', `/receipts/${stale.id}`);
for (const { email, page } of pages) ok(`no errors in the page for ${email}`, page.errors.length === 0, page.errors.join(' | '));
await browser.close();
console.log(`\nScreenshots: ${OUT}`);
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
