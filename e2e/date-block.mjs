// A date outside the batch stops the form on the invoice page until it is corrected, or the Med Ref asks the admin to allow it.
// Test database only: it closes the demo Med Ref's batch. Usage: node e2e/date-block.mjs [screenshot-dir]
import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chooseCharge, pastCode } from './form-helpers.mjs';
import { B, F, H, PNG, call, closeBatch, daysAgo, loginAll, tag, today } from './payment-helpers.mjs';

const OUT = process.argv[2] ?? path.join(os.tmpdir(), 'reimsys-date-shots');
fs.mkdirSync(OUT, { recursive: true });
const photo = path.join(OUT, `receipt-${Date.now()}.png`);
fs.writeFileSync(photo, Buffer.concat([PNG, Buffer.from(String(Date.now()))]));

const U = await loginAll();
await closeBatch(U, 'ana');
const mine = async () => (await call(U.ana, 'GET', '/batches/mine')).d.open;
const receipt = async (id) => (await call(U.ana, 'GET', `/receipts/${id}`)).d.receipt;
const browser = await chromium.launch({ channel: 'chrome' });
let failed = 0;
const ok = (name, cond, extra = '') => { console.log(cond ? '  ok  ' : '  FAIL', name, cond ? '' : extra); if (!cond) failed++; };
const errors = [];
async function open(size = { width: 1280, height: 820 }, scheme = 'light') {
  const ctx = await browser.newContext({ viewport: size, colorScheme: scheme, baseURL: process.env.WEB ?? 'http://localhost:5173' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/');
  await page.fill('input[type=email]', 'ana.reyes@example.com');
  await page.fill('input[type=password]', 'Reimsys#2026');
  await page.click('button[type=submit]');
  await page.waitForSelector('.shell');
  return page;
}
const shot = (page, name) => page.screenshot({ path: path.join(OUT, name + '.png'), fullPage: true });
const has = (page, sel, timeout = 8000) => page.locator(sel).first().waitFor({ timeout }).then(() => true, () => false);
const gone = (page, sel, timeout = 8000) => page.locator(sel).first().waitFor({ state: 'detached', timeout }).then(() => true, () => false);
const toast = (page, re) => page.waitForFunction((src) => [...document.querySelectorAll('.toast')].some((t) => new RegExp(src).test(t.textContent ?? '')), re.source, { timeout: 15_000 }).then(() => true, () => false);
const title = (page) => page.locator('.steph').innerText();
const nextBtn = (page) => page.locator('.formbar button:has-text("Next")');
const date = (page) => page.locator('.card input[type=date]').first();
const blocked = '[data-testid=date-blocked]', asked = '[data-testid=date-asked]', waiting = '[data-testid=date-waiting]';

/** A new form, up to the invoice page with everything but the date filled in. */
async function toInvoice(page, payee, amount = '120') {
  await page.goto('/receipts/new');
  await pastCode(page);
  await page.getByRole('radio', { name: /^No/ }).first().click();
  await nextBtn(page).click();
  await page.waitForSelector('.steph:has-text("Invoice details")');
  await page.getByLabel('Vendor complete name').fill(payee);
  await page.getByLabel('Vendor complete address').fill('Test Street, Test City');
  await page.getByLabel(/Amount paid to vendor/).fill(amount);
}
async function give(page, reason) {
  await page.click('[data-testid=request-allow]');
  await page.fill('.modal textarea', reason);
  await page.click('.modal button:has-text("Use this reason")');
}
async function finishForm(page, { file = true } = {}) {
  await nextBtn(page).click();
  await page.getByLabel('Specific reason for spending').fill('Test receipt');
  await chooseCharge(page);
  await page.getByRole('radio', { name: /^Fuel/ }).first().click();
  await nextBtn(page).click();
  await page.waitForSelector('.drop');
  if (file) await page.setInputFiles('input[type=file][multiple]', photo);
}
const idOf = (page) => Number(page.url().match(/receipts\/(\d+)/)[1]);
const old = daysAgo(5), older = daysAgo(9);

console.log('No open batch');
const ana = await open();
await toInvoice(ana, `No batch ${tag}`);
ok("today's date is fine", (await ana.locator(blocked).count()) === 0 && await nextBtn(ana).isEnabled());
await date(ana).fill(old);
ok('an older date is stopped, and a batch is asked for first', await has(ana, blocked) && /no open batch/i.test(await ana.locator(blocked).innerText()) && await nextBtn(ana).isDisabled() && (await ana.locator('[data-testid=request-allow]').count()) === 0);
await shot(ana, '1-no-batch');
await ana.locator(`${blocked} [data-testid=open-batch]`).click();
ok('after opening a batch there, the request button shows', await has(ana, '[data-testid=request-allow]'));
const batch = await mine();

console.log('\nBlocked on the invoice page');
await toInvoice(ana, `Older ${tag}`);
await date(ana).fill(old);
ok('the message names the batch', await has(ana, blocked) && (await ana.locator(blocked).innerText()).includes(batch.code));
ok('Next cannot be pressed, and says why', await nextBtn(ana).isDisabled() && await ana.locator('[data-testid=next-why]').isVisible());
await ana.getByLabel('Vendor complete name').press('Enter');
ok('Enter does not get past either', (await title(ana)) === 'Invoice details');
const later = await ana.locator('.steps .stepbtn').evaluateAll((all) => all.slice(3).map((b) => b.disabled));
ok('the later steps in the bar are locked', later.length > 0 && later.every(Boolean), JSON.stringify(later));
await shot(ana, '2-blocked');
await date(ana).fill(today());
ok('correcting the date lets them go on', await gone(ana, blocked) && await nextBtn(ana).isEnabled());
await date(ana).fill(old);
await ana.click('[data-testid=request-allow]');
await ana.fill('.modal textarea', 'ab');
ok('a reason is needed', await ana.locator('.modal button:has-text("Use this reason")').isDisabled());
await shot(ana, '3-reason');
await ana.click('.modal button:has-text("Cancel")');
ok('cancel keeps it blocked', await has(ana, blocked) && await nextBtn(ana).isDisabled());
await give(ana, 'Bought on a trip and found late');
ok('with a reason, Next opens', await has(ana, asked) && /found late/.test(await ana.locator(asked).innerText()) && await nextBtn(ana).isEnabled());
await shot(ana, '4-asked');
await date(ana).fill(older);
ok('another old date has to be asked again', await has(ana, blocked) && await nextBtn(ana).isDisabled());
await date(ana).fill(old);
ok('back to the date that was asked about, the reason still holds', await has(ana, asked));
await ana.click(`${asked} button:has-text("Do not ask")`);
ok('"Do not ask" blocks it again', await has(ana, blocked) && await nextBtn(ana).isDisabled());
await give(ana, 'Bought on a trip and found late');
await ana.click(`${asked} button:has-text("Change reason")`);
ok('the reason can be changed, starting from the old one', (await ana.inputValue('.modal textarea')) === 'Bought on a trip and found late');
await ana.fill('.modal textarea', 'Found the receipt after the trip');
await ana.click('.modal button:has-text("Use this reason")');
await ana.waitForSelector('.draftstat:has-text("All changes saved")');
await ana.reload();
ok('the reason is still there after a reload', await has(ana, asked) && /after the trip/.test(await ana.locator(asked).innerText()));
await finishForm(ana);
ok('the last step offers to send it to the admin', await ana.locator('.formbar button:has-text("Send to admin for approval")').isVisible() && (await ana.locator('.formbar button:has-text("Submit for checking")').count()) === 0);
ok('and the review says so', /only if an admin accepts it/.test(await ana.locator('.review').innerText()));
await shot(ana, '5-last-step');
await ana.click('button:has-text("Send to admin for approval")');
ok('it says it was sent', await toast(ana, /Sent to the admins/));
await ana.waitForURL(/\/receipts\/\d+$/, { timeout: 15_000 });
const one = await receipt(idOf(ana));
ok('the request is waiting, with the reason, for this batch', one.status === 'draft' && one.lateRequest?.status === 'pending' && /after the trip/.test(one.lateRequest.reason) && one.lateRequest.batchCode === batch.code, JSON.stringify(one.lateRequest));
ok('its page shows it is waiting', await has(ana, '[data-testid=request-pending]'));
const admins = (await call(U.admin, 'GET', `/receipts/${one.id}`)).d.receipt;
ok('the Admin sees the request', admins.lateRequest?.status === 'pending');

console.log('\nEditing while it waits');
await ana.goto(`/receipts/${one.id}/edit`);
await pastCode(ana);
await nextBtn(ana).click();
ok('it shows as waiting and Next is open', await has(ana, waiting) && await nextBtn(ana).isEnabled());
await ana.getByLabel('Vendor complete name').fill(`Older renamed ${tag}`);
await finishForm(ana, { file: false });
ok('only "Save changes" is offered', (await ana.locator('.formbar button.pri').count()) === 0 && await ana.locator('.formbar button:has-text("Save changes")').isVisible());
await ana.click('button:has-text("Save changes")');
ok('saving keeps the request', await toast(ana, /still waiting/));
ok('(on the server too)', (await receipt(one.id)).lateRequest?.status === 'pending');
await ana.goto(`/receipts/${one.id}/edit`);
await pastCode(ana);
await nextBtn(ana).click();
await has(ana, waiting);
await date(ana).fill(older);
ok('changing the date blocks it until asked again', await has(ana, blocked) && await nextBtn(ana).isDisabled());
await give(ana, 'The date was typed wrongly the first time');
await finishForm(ana, { file: false });
await ana.click('button:has-text("Send to admin for approval")');
await ana.waitForURL(/\/receipts\/\d+$/, { timeout: 15_000 });
const again = await receipt(one.id);
ok('the old request is replaced by one for the new date', again.receiptDate === older && again.lateRequest?.status === 'pending' && /typed wrongly/.test(again.lateRequest.reason), JSON.stringify([again.receiptDate, again.lateRequest]));

console.log('\nThe server fails while the request is sent');
await toInvoice(ana, `Fails once ${tag}`, '130');
await date(ana).fill(old);
await give(ana, 'Server trouble check');
await finishForm(ana);
let fail = true;
await ana.route('**/late-request', (r) => (fail ? (fail = false, r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"code":"X","message":"Something went wrong."}}' })) : r.continue()));
await ana.click('button:has-text("Send to admin for approval")');
await ana.waitForURL(/\/receipts\/\d+\/edit$/, { timeout: 15_000 });
ok('the form stays on the saved receipt and says so', await toast(ana, /Your receipt is saved/));
await ana.waitForSelector('.drop');
const two = idOf(ana);
ok('the reason is kept, so the button still sends it', await has(ana, '.formbar button:has-text("Send to admin for approval")') && (await title(ana)) === 'Proof and review');
await ana.click('button:has-text("Send to admin for approval")');
await ana.waitForURL(/\/receipts\/\d+$/, { timeout: 15_000 });
ok('pressing again sends it, once', (await receipt(two)).lateRequest?.status === 'pending' && /trouble check/.test((await receipt(two)).lateRequest.reason));
await ana.unroute('**/late-request');

console.log('\nThe request arrives but the answer is lost');
await toInvoice(ana, `Answer lost ${tag}`, '140');
await date(ana).fill(old);
await give(ana, 'Lost answer check');
await finishForm(ana);
await ana.route('**/late-request', async (r) => { await r.fetch(); await r.abort(); });
await ana.click('button:has-text("Send to admin for approval")');
ok('it is reported as sent', await toast(ana, /Sent to the admins/));
await ana.waitForURL(/\/receipts\/\d+$/, { timeout: 15_000 });
ok('and the request is there', (await receipt(idOf(ana))).lateRequest?.status === 'pending');
await ana.unroute('**/late-request');

console.log('\nAn unfinished form saved past the date');
const data = { bir: 'no', date: old, payee: `Old draft ${tag}`, vendorAddress: 'Test Street, Test City', amount: '150', spendReason: 'Test', classification: 'fuel', chargeLocationId: '1' };
const put = (await call(U.ana, 'PUT', '/form-drafts', { step: 4, data })).d.draft;
await ana.goto(`/receipts/new?draft=${put.id}`);
ok('opening it goes back to the date', await has(ana, blocked) && (await title(ana)) === 'Invoice details');
await call(U.ana, 'DELETE', `/form-drafts/${put.id}`);

console.log('\nThe batch is closed after the reason was given');
const r = (await call(U.ana, 'POST', '/receipts', { payee: `Fills ${tag}`, receiptDate: today(), amount: 60, ...F })).d.receipt;
const fd = new FormData();
fd.append('files', new Blob([Buffer.concat([PNG, Buffer.from('fills' + tag)])], { type: 'image/png' }), 'receipt.png');
const up = (await (await fetch(`${B}/receipts/${r.id}/evidence`, { method: 'POST', headers: H(U.ana, false), body: fd })).json()).receipt;
await call(U.ana, 'POST', `/receipts/${up.id}/submit`, { version: up.version });
await toInvoice(ana, `Closed meanwhile ${tag}`, '160');
await date(ana).fill(old);
await give(ana, 'Closed batch check');
await finishForm(ana);
await closeBatch(U, 'ana');
ok('(the batch is closed)', (await mine()) === null);
await ana.click('button:has-text("Send to admin for approval")');
ok('nothing is sent: back to the date, asking to open a batch', await has(ana, blocked) && /no open batch/i.test(await ana.locator(blocked).innerText()), await ana.locator('.card').innerText());
ok('and no receipt was made', !(await call(U.ana, 'GET', `/receipts?q=${encodeURIComponent('Closed meanwhile ' + tag)}`)).d.receipts?.length);
await ana.locator(`${blocked} [data-testid=open-batch]`).click();
ok('with a batch open again the given reason counts', await has(ana, asked));
await ana.getByRole('button', { name: 'Start over' }).click().catch(() => undefined);

console.log('\nWith a BIR invoice');
if (!(await mine())) await call(U.ana, 'POST', '/batches', {});
const bir = { bir: 'yes', underCo: 'no', date: old, invoiceNo: 'INV-' + Date.now(), payee: `Invoice ${tag}`, vendorAddress: 'Test Street, Test City', vendorTin: '123-456-789-00000', amount: '1120', type: 'product' };
const birDraft = (await call(U.ana, 'PUT', '/form-drafts', { step: 3, data: bir })).d.draft;
await ana.goto(`/receipts/new?draft=${birDraft.id}`);
ok('an invoice with an old date is stopped on the same page', await has(ana, blocked) && (await title(ana)) === 'Invoice details' && await nextBtn(ana).isDisabled());
await shot(ana, '8-bir-blocked');
await give(ana, 'Invoice reached us late');
await nextBtn(ana).click();
ok('with a reason it goes on to the VAT details', await has(ana, '.steph:has-text("VAT details")'), await ana.locator('.card').innerText());
await call(U.ana, 'DELETE', `/form-drafts/${birDraft.id}`);

console.log('\nOn a phone');
for (const scheme of ['light', 'dark']) {
  const phone = await open({ width: 360, height: 740 }, scheme);
  await toInvoice(phone, `Phone ${scheme} ${tag}`, '170');
  await date(phone).fill(old);
  await has(phone, blocked);
  const fits = () => phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  ok(`${scheme}: blocked page fits`, await fits());
  await shot(phone, `6-phone-blocked-${scheme}`);
  await give(phone, 'A long reason without many breaks: ' + 'receiptfoundlateafterthetripABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789');
  await has(phone, asked);
  ok(`${scheme}: asked page fits`, await fits());
  await shot(phone, `7-phone-asked-${scheme}`);
}

ok('no script errors', errors.length === 0, errors.join('\n'));
await browser.close();
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
