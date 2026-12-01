// Drives the two client requests in Chrome: a Med Ref chooses the batch of her receipt (on the receipt page and in the form), the
// draft joins when she submits; and the Receipts search finds a receipt from any words on it. Computer and phone.
// Needs the API (4000) and the web app (5173) running, and the seed applied. Usage: node e2e/search-batch-choice-ui.mjs [screenshot-dir]
import { chromium } from 'playwright';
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
const batch = (await call(U.rica, 'POST', '/batches', { name: `Pasig week ${word}` })).d.batch;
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
await ana.waitForSelector(`.modal select option[value="${batch.id}"]`, { state: 'attached' });
await ana.selectOption('.modal select[aria-label=Batch]', String(batch.id));
await shot(ana, 'choose-batch');
await ana.click('.modal button:has-text("Save")');
ok('saving says it joins when she submits', await toastSays(ana, new RegExp(`It joins ${batch.code} when you submit`)));
await ana.waitForSelector('[data-testid=want-batch]');
ok('the receipt shows the batch it will join', (await ana.locator('[data-testid=want-batch]').innerText()).includes(batch.code));

console.log('\nThe form shows the same choice');
await ana.goto(`/receipts/${D.id}/edit?step=spend`);
await ana.waitForSelector('select[aria-label=Batch]:not([disabled])');
ok('the batch field shows her choice', (await ana.locator('select[aria-label=Batch]').inputValue()) === String(batch.id));
ok('and says it joins when she submits', await ana.locator('text=It joins the batch when you submit.').isVisible());
await shot(ana, 'form-batch');

console.log('\nThe review before submitting states the address and the batch');
const reviewNow = async () => { await ana.click('.card button:has-text("Next")'); await ana.waitForSelector('.review'); return ana.locator('.review').innerText(); };
const shown = await reviewNow();
ok('the review lists the vendor address', /Vendor address\s+Test Street, Test City/.test(shown), shown);
ok('and the chosen batch, by code and name', shown.includes(`${batch.code} · Pasig week ${word}`), shown);
await shot(ana, 'review');
await ana.getByRole('button', { name: 'Back', exact: true }).click();
await ana.selectOption('select[aria-label=Batch]', '');
const without = await reviewNow();
ok('choosing no batch shows "No batch"', /Batch\s+No batch/.test(without), without);

console.log('\nThe choice is kept with the unfinished form');
const forms = () => ana.evaluate(async () => (await (await fetch('/api/form-drafts', { headers: { 'x-requested-with': 'reimsys' } })).json()).drafts);
/** Waits for the server: a save runs a moment after the last change. */
const until = async (check) => { for (let i = 0; i < 40; i++) { if (check(await forms())) return true; await ana.waitForTimeout(200); } return false; };
const field = 'select[aria-label=Batch]';
const reopened = async () => { await ana.reload(); await ana.waitForSelector(`${field}:not([disabled])`); return ana.locator(field).inputValue(); };
const other = (await call(U.rica, 'POST', '/batches', { name: `Other week ${word}` })).d.batch;
await ana.goto(`/receipts/${D.id}/edit?step=spend`);
await ana.waitForSelector(`${field}:not([disabled])`);
await ana.selectOption(field, String(other.id));
ok('a changed batch is saved with the unfinished form', await until((l) => l.some((d) => d.receiptId === D.id)));
await ana.waitForSelector('[data-testid=draft-status]:has-text("All changes saved")');
ok('and is still chosen after a refresh', (await reopened()) === String(other.id));
await ana.selectOption(field, '');
await ana.waitForTimeout(1500);
ok('"No batch" is kept after a refresh too', (await reopened()) === '');
await ana.selectOption(field, String(batch.id));
ok('going back to the receipt\'s own batch leaves nothing to restore', await until((l) => !l.some((d) => d.receiptId === D.id)));
ok('and a refresh shows it', (await reopened()) === String(batch.id));
ok('saving the receipt was never needed: it still has its own choice', (await call(U.ana, 'GET', `/receipts/${D.id}`)).d.receipt.wantBatch.id === batch.id);

// A new form: picked, left, continued from the list, saved.
await ana.goto('/receipts/new');
await ana.waitForSelector('.steps');
await ana.getByRole('radio', { name: /^No/ }).first().click();
const next = () => ana.click('.card button:has-text("Next")');
await next();
await ana.getByLabel('Vendor complete name').fill('Batch Keep ' + word);
await ana.getByLabel('Vendor complete address').fill('Cebu');
await ana.getByLabel(/Amount paid to vendor/).fill('55');
await next();
await ana.getByLabel('Specific reason for spending').fill('Water');
await ana.getByRole('radio', { name: /^Fuel/ }).first().click();
await ana.getByLabel('Choose where to charge').selectOption({ index: 1 });
await ana.waitForSelector(`${field}:not([disabled])`);
await ana.selectOption(field, String(other.id));
await ana.waitForURL(/draft=\d+/);
await ana.waitForTimeout(1500);
const kept = Number(new URL(ana.url()).searchParams.get('draft'));
await ana.goto('/receipts');
await ana.goto(`/receipts/new?draft=${kept}`);
await ana.waitForSelector(`${field}:not([disabled])`);
ok('a new unfinished form comes back with its batch', (await ana.locator(field).inputValue()) === String(other.id));
await call(U.rica, 'PATCH', `/batches/${other.id}`, { closed: true });
await ana.reload();
await ana.waitForSelector(`${field}:not([disabled])`);
const goneText = await ana.locator(`${field} option:checked`).innerText();
ok('if that batch has closed meanwhile, the field says so', /has closed/.test(goneText), goneText);
await shot(ana, 'batch-gone');
await call(U.rica, 'PATCH', `/batches/${other.id}`, { closed: false });
await ana.reload();
await ana.waitForSelector(`${field}:not([disabled])`);
await next();
await ana.click('button:has-text("Save draft")');
await ana.waitForURL(/\/receipts\/\d+$/);
const savedReceipt = (await call(U.ana, 'GET', `/receipts/${ana.url().match(/(\d+)$/)[1]}`)).d.receipt;
ok('saving the restored form gives the receipt that batch', savedReceipt.wantBatch?.id === other.id, JSON.stringify(savedReceipt.wantBatch));
ok('and no unfinished form is left', await until((l) => !l.some((d) => d.id === kept)));
await call(U.ana, 'DELETE', `/receipts/${savedReceipt.id}`);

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
await phone.waitForSelector('.modal select[aria-label=Batch]');
ok('the batch chooser fits the phone', await noSideScroll(phone));
await shot(phone, 'phone-choose-batch');

for (const { email, page } of pages) ok(`no errors in the page for ${email}`, page.errors.length === 0, page.errors.join(' | '));
await browser.close();
console.log(`\nScreenshots: ${OUT}`);
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
