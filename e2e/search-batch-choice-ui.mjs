// Drives the two client requests in Chrome: a Med Ref chooses the batch of her receipt (on the receipt page and as the "Reimbursement code (batch)"
// question on the form), the draft joins when she submits, and nothing is submitted when that batch has closed meanwhile; and the Receipts search finds
// a receipt from any words on it. Computer and phone.
// Needs the API (4000) and the web app (5173) running, and the seed applied. Usage: node e2e/search-batch-choice-ui.mjs [screenshot-dir]
import { chromium } from 'playwright';
import { batchField, batchValue, chooseBatch } from './batch-select.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { B, F, H, PNG, call, loginAll, tag, today } from './payment-helpers.mjs';

const OUT = process.argv[2] ?? path.join(os.tmpdir(), 'reimsys-choice-shots');
fs.mkdirSync(OUT, { recursive: true });
const U = await loginAll();
const word = tag.split(' ').pop();
async function draft(payee, extra = {}) {
  const r = (await call(U.ana, 'POST', '/receipts', { payee: `${payee} ${tag}`, receiptDate: today(), amount: 345.6, ...F, ...extra })).d.receipt;
  const f = new FormData();
  f.append('files', new Blob([Buffer.concat([PNG, Buffer.from(payee + tag + Math.random())])], { type: 'image/png' }), 'receipt.png');
  return (await (await fetch(`${B}/receipts/${r.id}/evidence`, { method: 'POST', headers: H(U.ana, false), body: f })).json()).receipt;
}
const newBatch = async (name) => (await call(U.rica, 'POST', '/batches', { name: `${name} ${word}` })).d.batch;
const close = (b, closed = true) => call(U.rica, 'PATCH', `/batches/${b.id}`, { closed });
const receipt = async (id) => (await call(U.ana, 'GET', `/receipts/${id}`)).d.receipt;
const batch = await newBatch('Pasig week');
const D = await draft('Choice UI', { reasonForSpending: `Seminar kit for Pasig ${word}` });

const browser = await chromium.launch({ channel: 'chrome' });
let failed = 0;
const ok = (name, cond, extra = '') => { console.log(cond ? '  ok  ' : '  FAIL', name, cond ? '' : extra); if (!cond) failed++; };
const pages = [];
async function open(email, size = { width: 1280, height: 820 }) {
  const ctx = await browser.newContext({ viewport: size, baseURL: process.env.WEB ?? 'http://localhost:5173' });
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
const toastSays = async (page, re) => page.waitForFunction((src) => [...document.querySelectorAll('.toast')].some((t) => new RegExp(src).test(t.textContent ?? '')), re.source, { timeout: 15_000 }).then(() => true, () => false);

console.log('The Med Ref chooses the batch on her receipt');
const ana = await open('ana.reyes@example.com');
await ana.goto(`/receipts/${D.id}`);
await ana.waitForSelector('[data-testid=pick-batch]');
ok('her draft offers "Choose batch"', (await ana.locator('[data-testid=pick-batch]').innerText()).includes('Choose batch'));
await ana.click('[data-testid=pick-batch]');
await chooseBatch(ana, batch.id, '.modal');
await shot(ana, 'choose-batch');
await ana.click('.modal button:has-text("Save")');
ok('saving says it joins when she submits', await toastSays(ana, new RegExp(`It joins ${batch.code} when you submit`)));
await ana.waitForSelector('[data-testid=want-batch]');
ok('the receipt shows the batch it will join', (await ana.locator('[data-testid=want-batch]').innerText()).includes(batch.code));

const field = batchField;
const code = (page, name) => page.getByRole('radiogroup', { name: 'Reimbursement code' }).getByRole('radio', { name: new RegExp('^' + name) });
const picked = async (page, name) => (await code(page, name).getAttribute('aria-checked')) === 'true';
const next = (page = ana) => page.click('.card button:has-text("Next")');
const heading = (page = ana) => page.locator('.steph').innerText();
/** Waits for the question, with the open batches read. */
const question = async (page = ana) => { await page.waitForSelector('[data-testid=batch-question]'); await page.waitForFunction(() => !document.querySelector('[data-testid=batch-question]')?.textContent?.includes('Loading the open batches')); };
/** From the first step to the review, for a receipt already filled in. */
const toReview = async () => { for (let i = 0; i < 10 && !(await ana.locator('.review').count()); i++) await next(); await ana.waitForSelector('.review'); return ana.locator('.review').innerText(); };

console.log('\nThe form asks for the reimbursement code first');
await ana.goto(`/receipts/${D.id}/edit`);
await question();
ok('it is alone on the first page', (await heading()) === 'Reimbursement code' && (await ana.locator('.card .form .q').count()) === 1 && /^Reimbursement code \(batch\)/.test(await ana.locator('.card .form .q').innerText()));
ok('"Existing" is selected, with her batch', (await picked(ana, 'Existing')) && (await batchValue(ana)) === String(batch.id));
ok('and says it joins when she submits', await ana.locator('text=It joins the batch when you submit.').isVisible());
await shot(ana, 'form-batch');

console.log('\nThe review before submitting states the address and the code');
const shown = await toReview();
ok('the review lists the vendor address', /Vendor address\s+Test Street, Test City/.test(shown), shown);
ok('and the chosen batch, by code and name', shown.includes(`${batch.code} · Pasig week ${word}`), shown);
await shot(ana, 'review');
await ana.goto(`/receipts/${D.id}/edit`);
await question();
await code(ana, 'New').click();
ok('"New" hides the list of batches', (await ana.locator(field).count()) === 0);
const without = await toReview();
ok('and the review says "New (no batch yet)"', /Reimbursement code \(batch\)\s+New \(no batch yet\)/.test(without), without);

console.log('\nThe choice is kept with the unfinished form');
const forms = () => ana.evaluate(async () => (await (await fetch('/api/form-drafts', { headers: { 'x-requested-with': 'reimsys' } })).json()).drafts);
/** Waits for the server: a save runs a moment after the last change. */
const until = async (check) => { for (let i = 0; i < 40; i++) { if (check(await forms())) return true; await ana.waitForTimeout(200); } return false; };
const other = await newBatch('Other week');
await ana.goto(`/receipts/${D.id}/edit`); // the form just changed to "New" comes back on the step it was left on
const firstStep = async () => { await ana.waitForSelector('.steps'); while (await ana.getByRole('button', { name: 'Back', exact: true }).count()) await ana.getByRole('button', { name: 'Back', exact: true }).click(); await question(); };
const reopened = async () => { await ana.reload(); await firstStep(); return (await picked(ana, 'New')) ? 'new' : batchValue(ana); };
await firstStep();
await code(ana, 'Existing').click();
await chooseBatch(ana, other.id);
ok('a changed batch is saved with the unfinished form', await until((l) => l.some((d) => d.receiptId === D.id)));
await ana.waitForTimeout(1200);
ok('and is still chosen after a refresh', (await reopened()) === String(other.id));
await code(ana, 'New').click();
await ana.waitForTimeout(1500);
ok('"New" is kept after a refresh too', (await reopened()) === 'new');
await code(ana, 'Existing').click();
ok('going back to "Existing" brings back the receipt\'s own batch', (await batchValue(ana)) === String(batch.id));
ok('which leaves nothing to restore', await until((l) => !l.some((d) => d.receiptId === D.id)));
ok('the receipt itself never changed', (await receipt(D.id)).wantBatch.id === batch.id);

console.log('\nA new form');
await ana.goto('/receipts/new');
await question();
ok('"New" is already selected, and nothing counts as typed yet', (await picked(ana, 'New')) && (await ana.locator(field).count()) === 0);
await code(ana, 'Existing').click();
await next();
ok('"Existing" with nothing chosen cannot go on', (await heading()) === 'Reimbursement code' && /Choose a batch, or choose New/.test(await ana.locator('[data-testid=batch-question]').innerText()));
await shot(ana, 'batch-needed');
await chooseBatch(ana, other.id);
ok('choosing one clears the message', !/Choose a batch, or choose New/.test(await ana.locator('[data-testid=batch-question]').innerText()));
await next();
ok('then the BIR question is on its own page', (await heading()) === 'Reimbursement details' && !(await ana.locator('[data-testid=batch-question]').count()));
await ana.getByRole('radio', { name: /^No/ }).click(); // "With BIR-registered invoice?"
await next();
const vendor = 'Batch Keep ' + word;
await ana.getByLabel('Vendor complete name').fill(vendor);
await ana.getByLabel('Vendor complete address').fill('Cebu');
await ana.getByLabel(/Amount paid to vendor/).fill('55');
await next();
await ana.getByLabel('Specific reason for spending').fill('Water');
await ana.getByRole('radio', { name: /^Fuel/ }).first().click();
await ana.getByLabel('Choose where to charge').selectOption({ index: 1 });
await ana.waitForURL(/draft=\d+/);
await ana.waitForTimeout(1500);
const kept = Number(new URL(ana.url()).searchParams.get('draft'));
await ana.goto('/receipts');
await ana.goto(`/receipts/new?draft=${kept}`);
await firstStep();
ok('a new unfinished form comes back with its batch', (await batchValue(ana)) === String(other.id));

console.log('\nThe batch closes while the form is open: nothing is submitted');
await toReview();
await ana.setInputFiles('input[type=file][multiple]', { name: 'keep.png', mimeType: 'image/png', buffer: Buffer.concat([PNG, Buffer.from(vendor + Math.random())]) });
await close(other);
await ana.click('button:has-text("Submit for checking")');
ok('it says nothing was submitted', await toastSays(ana, /Nothing was submitted\. That batch has closed/));
await ana.waitForSelector('[data-testid=batch-question]');
ok('and goes back to the reimbursement code', (await heading()) === 'Reimbursement code' &&/That batch has closed/.test(await ana.locator('[data-testid=batch-question]').innerText()));
ok('the field shows the choice has closed', /has closed/.test(await ana.locator(field).innerText()));
ok('no receipt was made', (await call(U.ana, 'GET', `/receipts?q=${encodeURIComponent(`"${vendor}"`)}`)).d.items.length === 0);
await shot(ana, 'batch-gone');
await next();
ok('Next stays here until another choice is made', (await heading()) === 'Reimbursement code');
await code(ana, 'New').click();
await toReview();
ok('the photo is still attached', /keep\.png/.test(await ana.locator('.files').innerText()));
await ana.click('button:has-text("Submit for checking")');
await ana.waitForURL(/\/receipts\/\d+$/);
const sent = await receipt(Number(ana.url().match(/(\d+)$/)[1]));
ok('after choosing New it is submitted, with no batch', sent.status === 'submitted' && !sent.batch && !sent.wantBatch, JSON.stringify([sent.status, sent.batch]));
ok('and no unfinished form is left', await until((l) => !l.some((d) => d.id === kept)));
await call(U.ana, 'POST', `/receipts/${sent.id}/withdraw`, { version: sent.version });
await call(U.ana, 'DELETE', `/receipts/${sent.id}`);

console.log('\nThe same on the receipt page');
const gone = await newBatch('Closing week');
const E = await draft('Choice closes', {});
await call(U.ana, 'PUT', `/receipts/${E.id}/batch`, { batchId: gone.id });
await ana.goto(`/receipts/${E.id}`);
await ana.waitForSelector('[data-testid=want-batch]');
await close(gone);
await ana.click('button:has-text("Submit for checking")');
ok('submitting says nothing was submitted', await toastSays(ana, /Nothing was submitted\. Choose another batch, or none/));
await ana.waitForSelector(`.modal ${batchField}:not([disabled])`);
ok('and opens the batch chooser', /closed now/.test(await ana.locator(`.modal ${batchField}`).innerText()));
ok('the receipt is still a draft', (await receipt(E.id)).status === 'draft');
await shot(ana, 'receipt-page-gone');
await chooseBatch(ana, '', '.modal');
await ana.click('.modal button:has-text("Save")');
await ana.waitForSelector('.modal', { state: 'detached' });
await ana.waitForSelector('[data-testid=want-batch]', { state: 'detached' });
await ana.click('button:has-text("Submit for checking")');
ok('after choosing none it can be submitted', await toastSays(ana, /Submitted/) && (await receipt(E.id)).status === 'submitted');

console.log('\nA returned receipt that is already in a batch');
const returned = async (name, b) => {
  let r = await draft(name);
  r = (await call(U.ana, 'POST', `/receipts/${r.id}/submit`, { version: r.version })).d.receipt;
  await call(U.admin, 'POST', `/batches/${b.id}/receipts`, { receiptIds: [r.id] }); // an admin: Accounting only sees approved receipts
  r = await receipt(r.id);
  await fetch(`${B}/receipts/${r.id}/evidence/${r.evidence[0].id}/file?mode=view`, { headers: H(U.liza, false) });
  await call(U.liza, 'POST', `/receipts/${r.id}/return`, { version: r.version, note: 'Please check the address' });
  return receipt(r.id);
};
const resubmit = async () => { await toReview(); await ana.click('button:has-text("Resubmit for checking")'); await ana.waitForURL(/\/receipts\/\d+$/, { timeout: 15_000 }).catch(() => undefined); };
const shut = await newBatch('Shut week');
const R1 = await returned('Choice returned shut', shut);
ok('(set up: returned, in its batch)', R1.status === 'returned' && R1.batch?.id === shut.id, JSON.stringify([R1.status, R1.batch]));
await close(shut);
await ana.goto(`/receipts/${R1.id}/edit`);
await ana.waitForSelector('[data-testid=batch-stuck]');
ok('in a closed batch the code is shown and cannot be changed', (await ana.locator('[data-testid=batch-stuck]').innerText()).includes(shut.code) && !(await ana.locator('[data-testid=batch-question]').count()));
await resubmit();
const again = await receipt(R1.id);
ok('and it can still be sent again, staying in that batch', again.status === 'submitted' && again.batch?.id === shut.id, JSON.stringify([again.status, again.batch]));
const stays = await newBatch('Open week');
const R2 = await returned('Choice returned open', stays);
await ana.goto(`/receipts/${R2.id}/edit`);
await question();
ok('in an open batch "Existing" shows it', (await picked(ana, 'Existing')) && (await batchValue(ana)) === String(stays.id));
await code(ana, 'New').click();
ok('choosing "New" says it leaves that batch', (await ana.locator('[data-testid=batch-question]').innerText()).includes(`It leaves batch ${stays.code} when you save`));
await resubmit();
const left = await receipt(R2.id);
ok('and it is sent again outside the batch', left.status === 'submitted' && !left.batch, JSON.stringify([left.status, left.batch]));

console.log('\nSubmitting puts it in the batch');
await ana.goto(`/receipts/${D.id}`);
await ana.click('.actionbar button:has-text("Submit for checking"), button:has-text("Submit for checking")');
const confirm = ana.locator('.modal button:has-text("Submit for checking")');
if (await confirm.count()) await confirm.click();
await ana.waitForSelector(`text=Batch ${batch.code}`, { timeout: 15_000 }).catch(() => {});
await shot(ana, 'after-submit');
const meta = await ana.locator('.dh .meta').innerText();
ok('after submitting, the receipt is in the batch', meta.includes(`Batch ${batch.code}`), meta);
ok('and she can still change it while the batch is open', (await ana.locator('[data-testid=pick-batch]').innerText()).includes('Change batch'));

console.log('\nSearching with any words');
const admin = await open('admin@example.com');
await admin.goto('/receipts');
await admin.fill('input[aria-label="Search receipts"]', `seminar ${word} 345.60`);
await admin.waitForSelector(`text=${D.refNo}`, { timeout: 15_000 }).catch(() => {});
ok('words from the reason plus the amount find it', await admin.locator(`text=${D.refNo}`).first().isVisible());
ok('the box says it searches anything', (await admin.locator('input[aria-label="Search receipts"]').getAttribute('placeholder')).startsWith('Search anything'));
await admin.fill('input[aria-label="Search receipts"]', `seminar ${word} unicorn`);
await admin.waitForFunction((ref) => !document.body.innerText.includes(ref), D.refNo, { timeout: 15_000 }).catch(() => {});
ok('a word that is not on it leaves it out', !(await admin.locator(`text=${D.refNo}`).count()));
await shot(admin, 'search');

console.log('\nOn a phone');
const phone = await open('ana.reyes@example.com', { width: 390, height: 844 });
await phone.goto(`/receipts/${D.id}`);
await phone.waitForSelector('[data-testid=pick-batch]');
ok('the receipt page fits the phone', await noSideScroll(phone));
await phone.click('[data-testid=pick-batch]');
await phone.waitForSelector(`.modal ${batchField}`);
ok('the batch chooser fits the phone', await noSideScroll(phone));
await shot(phone, 'phone-choose-batch');
await newBatch('A branch with a very long batch name for the phone');
await phone.goto('/receipts/new');
await question(phone);
await code(phone, 'Existing').click();
await phone.waitForSelector(field);
ok('the question on the form fits the phone', await noSideScroll(phone));
await shot(phone, 'phone-form-batch');

// Tidy up the unfinished forms this run left.
for (const d of await forms()) if (!d.vendor || d.vendor.includes(word) || d.receiptId === D.id) await call(U.ana, 'DELETE', `/form-drafts/${d.id}`);
for (const { email, page } of pages) ok(`no errors in the page for ${email}`, page.errors.length === 0, page.errors.join(' | '));
await browser.close();
console.log(`\nScreenshots: ${OUT}`);
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
