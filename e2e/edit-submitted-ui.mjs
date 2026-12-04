// The Edit button on a submitted receipt: it asks first, takes the receipt back (the same step as Withdraw) and opens the form. Checks who
// sees it, Cancel, the way through to submitting again, a Checker acting at the same moment, a lost connection, double presses, the
// warning about batches and the phone layout. Chrome. Needs the API (4000) and the web app (5173) running, and the seed applied.
// Usage: node e2e/edit-submitted-ui.mjs [screenshot-dir]
import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { toLastStep } from './form-helpers.mjs';
import { B, F, H, PNG, call, checker, closeBatch, loginAll, tag, today } from './payment-helpers.mjs';

const OUT = process.argv[2] ?? path.join(os.tmpdir(), 'reimsys-edit-shots');
fs.mkdirSync(OUT, { recursive: true });
const { ok, done } = checker();
const U = await loginAll();
const word = tag.split(' ').pop();
const receipt = async (id) => (await call(U.ana, 'GET', `/receipts/${id}`)).d.receipt;
const history = async (id) => (await call(U.ana, 'GET', `/receipts/${id}/history`)).d.items;
const view = (c, r) => fetch(`${B}/receipts/${r.id}/evidence/${r.evidence[0].id}/file?mode=view`, { headers: H(c, false) });
const made = [];

/** A receipt of Ana's, submitted (unless `status` is 'draft'): submitting puts it in her batch. */
async function make(name, { status = 'submitted' } = {}) {
  let r = (await call(U.ana, 'POST', '/receipts', { payee: `${name} ${tag}`, receiptDate: today(), amount: 210, ...F })).d.receipt;
  const f = new FormData();
  f.append('files', new Blob([Buffer.concat([PNG, Buffer.from(name + tag + Math.random())])], { type: 'image/png' }), 'receipt.png');
  r = (await (await fetch(`${B}/receipts/${r.id}/evidence`, { method: 'POST', headers: H(U.ana, false), body: f })).json()).receipt;
  if (status !== 'draft') r = (await call(U.ana, 'POST', `/receipts/${r.id}/submit`, { version: r.version })).d.receipt;
  made.push(r.id);
  return receipt(r.id);
}

const browser = await chromium.launch({ channel: 'chrome' });
const errors = [];
async function open(email, size = { width: 1280, height: 860 }) {
  const ctx = await browser.newContext({ viewport: size, baseURL: process.env.WEB ?? 'http://localhost:5173' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  // The failed requests this script causes on purpose are not browser errors.
  page.on('console', (m) => m.type() === 'error' && !/401|403|404|409|ERR_FAILED|ERR_INTERNET_DISCONNECTED|Failed to fetch/.test(m.text()) && errors.push(m.text()));
  page.withdraws = 0;
  page.on('request', (q) => q.method() === 'POST' && /\/receipts\/\d+\/withdraw$/.test(q.url()) && page.withdraws++);
  await page.goto('/');
  await page.fill('input[type=email]', email);
  await page.fill('input[type=password]', 'Reimsys#2026');
  await page.click('button[type=submit]');
  await page.waitForSelector('.shell');
  return page;
}
const shot = (page, name) => page.screenshot({ path: path.join(OUT, name + '.png'), fullPage: true });
const toastSays = (page, re) => page.waitForFunction((src) => [...document.querySelectorAll('.toast')].some((t) => new RegExp(src).test(t.textContent ?? '')), re.source, { timeout: 15_000 }).then(() => true, () => false);
const editButton = (page) => page.locator('[data-testid=edit-submitted]');
const editLink = (page) => page.locator('.actionbar a:has-text("Edit")');
const modal = (page) => page.locator('.modal');
const go = async (page, r) => { await page.goto(`/receipts/${r.id}`); await page.waitForSelector('.actionbar'); };
const ask = async (page) => { await editButton(page).click(); await modal(page).waitFor(); };
const confirm = (page) => modal(page).getByRole('button', { name: 'Edit receipt' }).click();

const ana = await open('ana.reyes@example.com');
const liza = await open('liza.santos@example.com');

console.log('Who sees it');
const A = await make('Edit way');
await go(ana, A);
ok('the owner of a submitted receipt sees Edit and still sees Withdraw', (await editButton(ana).count()) === 1 && (await ana.locator('.actionbar button:has-text("Withdraw")').count()) === 1);
await go(liza, A);
ok('the Checker does not', (await editButton(liza).count()) === 0 && (await editLink(liza).count()) === 0);
const draft = await make('Edit draft', { status: 'draft' });
await go(ana, draft);
ok('a draft keeps its one ordinary Edit', (await editButton(ana).count()) === 0 && (await editLink(ana).count()) === 1);

console.log('\nCancel changes nothing');
await go(ana, A);
await ask(ana);
ok('it asks first, and says to submit again', /takes RC-\d{4}-\d+ back from checking/.test(await modal(ana).innerText()) && /Submit it again/.test(await modal(ana).innerText()));
ok('and that it leaves its batch only for now', new RegExp(`leaves batch ${A.batch.code} for now and goes back when you submit`).test(await modal(ana).innerText()));
await shot(ana, 'ask');
await modal(ana).getByRole('button', { name: 'Cancel' }).click();
await ask(ana);
await ana.keyboard.press('Escape');
await modal(ana).waitFor({ state: 'detached' });
ok('Cancel and Escape both leave it submitted, with nothing sent', ana.withdraws === 0 && (await receipt(A.id)).status === 'submitted' && (await receipt(A.id)).version === A.version);

console.log('\nEdit, change, submit again');
await ask(ana);
await confirm(ana);
await ana.waitForURL(new RegExp(`/receipts/${A.id}/edit$`));
await ana.waitForSelector('.steps');
ok('the form opens', (await ana.locator('h1:has-text("Edit receipt")').count()) === 1 && !(await ana.locator('text=can no longer be edited').count()));
ok('and says it is a draft now', await toastSays(ana, /It is a draft now/));
ok('the receipt really is a draft', (await receipt(A.id)).status === 'draft');
await ana.click('.card button:has-text("Next")'); // reimbursement code
await ana.click('.card button:has-text("Next")'); // BIR question
await ana.getByLabel('Vendor complete name').waitFor();
ok('with the saved answers in it', (await ana.getByLabel('Vendor complete name').inputValue()) === A.payee && (await ana.getByLabel(/Amount paid to vendor/).inputValue()) === '210');
ok('and no "unfinished form" notice', (await ana.locator('[data-testid=draft-restored]').count()) === 0);
await ana.getByLabel(/Amount paid to vendor/).fill('315.50');
await toLastStep(ana);
await ana.click('button:has-text("Submit for checking")');
await ana.waitForURL(new RegExp(`/receipts/${A.id}$`));
await editButton(ana).waitFor();
const A2 = await receipt(A.id);
ok('it is submitted again with the new amount', A2.status === 'submitted' && A2.amount === 315.5, JSON.stringify([A2.status, A2.amount]));
const events = (await history(A.id)).map((h) => h.action);
ok('the history shows the withdrawal and the second submit', events.includes('receipt.withdraw') && events.filter((e) => e === 'receipt.submit').length === 2, events.join(','));

console.log('\nLeaving the form without submitting');
const L = await make('Edit leave');
await go(ana, L);
await ask(ana);
await confirm(ana);
await ana.waitForURL(/\/edit$/);
await ana.waitForSelector('.steps');
await ana.click('a.back');
await ana.waitForURL(new RegExp(`/receipts/${L.id}$`));
await ana.waitForSelector('.pill:has-text("Draft")');
ok('it stays a draft, with the ordinary Edit to go back in', (await editLink(ana).count()) === 1 && (await editButton(ana).count()) === 0);

console.log('\nThe Checker marks it checked while the question is open');
const R = await make('Edit race');
await go(ana, R);
await ask(ana);
await view(U.liza, R);
const checked = await call(U.liza, 'POST', `/receipts/${R.id}/check`, { version: R.version });
ok('(set up) the Checker checked it', checked.s === 200, JSON.stringify(checked.d));
// The page may have heard of it already: either way pressing now must change nothing.
await confirm(ana);
ok('she is told it could not be done', await toastSays(ana, /cannot be changed this way|Someone else changed/));
await modal(ana).waitFor({ state: 'detached' });
await ana.waitForSelector('.pill:has-text("Checked")');
ok('it stays checked, she stays on the receipt, and Edit is gone', (await receipt(R.id)).status === 'checked' && new URL(ana.url()).pathname === `/receipts/${R.id}` && (await editButton(ana).count()) === 0 && (await editLink(ana).count()) === 0);
await ana.goto(`/receipts/${R.id}/edit`);
ok('and the form address does not open it', await ana.locator('text=This receipt can no longer be edited').waitFor().then(() => true, () => false));

console.log('\nThe connection drops');
const N = await make('Edit offline');
await go(ana, N);
await ana.route('**/api/receipts/*/withdraw', (route) => route.abort());
await ask(ana);
await confirm(ana);
await modal(ana).waitFor({ state: 'detached' });
ok('an error is shown and nothing changes', (await ana.locator('.toast').count()) > 0 && (await receipt(N.id)).status === 'submitted' && new URL(ana.url()).pathname === `/receipts/${N.id}`);
await ana.unroute('**/api/receipts/*/withdraw');
await ask(ana);
await confirm(ana);
await ana.waitForURL(/\/edit$/);
ok('pressing again once it is back works', (await receipt(N.id)).status === 'draft');

console.log('\nPressing twice');
const T = await make('Edit twice');
await go(ana, T);
await ana.route('**/api/receipts/*/withdraw', async (route) => { await new Promise((s) => setTimeout(s, 1200)); await route.continue(); });
await ask(ana);
const before = ana.withdraws;
// A quick double press, at a speed a person can manage. (With no gap at all, which only a script can do, the button has not yet
// switched off and a second request goes out; the server refuses that one, so nothing is done twice.)
const box = await modal(ana).getByRole('button', { name: 'Edit receipt' }).boundingBox();
await ana.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
await ana.waitForTimeout(50);
await ana.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
ok('both buttons are off while it is being sent',
(await modal(ana).getByRole('button', { name: 'Edit receipt' }).isDisabled()) && (await modal(ana).getByRole('button', { name: 'Cancel' }).isDisabled()));
await ana.keyboard.press('Escape');
ok('Escape does not close the question halfway', (await modal(ana).count()) === 1);
await ana.waitForURL(/\/edit$/);
await ana.waitForTimeout(1500); // long enough for a second request to be answered too
ok('only one request was sent', ana.withdraws - before === 1);
ok('and no error is shown', (await ana.locator('.toast', { hasText: /Someone else|cannot be changed/ }).count()) === 0);
await ana.unroute('**/api/receipts/*/withdraw');

console.log('\nIn an open batch');
await closeBatch(U, 'ana'); // a fresh one, so nothing from above is in it
const O = await make('Edit in batch');
const openBatch = O.batch;
ok('(set up) submitted into the batch', !!openBatch && !openBatch.closedAt);
await go(ana, O);
await ask(ana);
ok('it says the receipt leaves the batch and rejoins', new RegExp(`leaves batch ${openBatch.code} for now and goes back when you submit`).test(await ana.locator('[data-testid=edit-batch-open]').innerText()));
await confirm(ana);
await ana.waitForURL(/\/edit$/);
await ana.waitForSelector('[data-testid=batch-question]');
await toLastStep(ana);
await ana.click('button:has-text("Submit for checking")');
await ana.waitForURL(new RegExp(`/receipts/${O.id}$`));
await editButton(ana).waitFor();
ok('and it is back in the batch after submitting', (await receipt(O.id)).batch?.id === openBatch.id);

console.log('\nThe batch closed after the page was opened');
const C = await make('Edit closed batch');
const closing = C.batch;
await go(ana, C);
await closeBatch(U, 'ana');
await ask(ana);
ok('it warns that the batch is closed', await ana.locator('[data-testid=edit-batch-closed]').waitFor().then(() => true, () => false));
ok('and says it goes back into it if the date and amount stay the same', /goes back into it when you submit again, as long as the date and amount stay the same/.test(await ana.locator('[data-testid=edit-batch-closed]').innerText()));
await shot(ana, 'ask-closed-batch');
await modal(ana).getByRole('button', { name: 'Cancel' }).click();
ok('Cancel keeps it in the closed batch', (await receipt(C.id)).batch?.id === closing.id && (await receipt(C.id)).status === 'submitted');

console.log('\nOn a phone');
const phone = await open('ana.reyes@example.com', { width: 360, height: 740 });
await go(phone, C);
await ask(phone);
await phone.locator('[data-testid=edit-batch-closed]').waitFor();
const fits = await phone.evaluate(() => { const m = document.querySelector('.modal').getBoundingClientRect(); return document.documentElement.scrollWidth <= innerWidth + 1 && m.left >= 0 && m.right <= innerWidth + 1; });
ok('the question fits the screen', fits);
await shot(phone, 'phone-ask');
ok('both buttons can be reached', (await modal(phone).getByRole('button', { name: 'Cancel' }).isVisible()) && (await modal(phone).getByRole('button', { name: 'Edit receipt' }).isVisible()));

// Tidy up what can be removed: checked and later records stay, as in real use.
for (const id of made) {
  let r = await receipt(id);
  if (r?.status === 'submitted') r = (await call(U.ana, 'POST', `/receipts/${id}/withdraw`, { version: r.version })).d?.receipt;
  if (r?.status === 'draft') await call(U.ana, 'DELETE', `/receipts/${id}`);
}
ok('no browser errors', errors.length === 0);
if (errors.length) console.log(errors.slice(0, 5));
await browser.close();
done();
