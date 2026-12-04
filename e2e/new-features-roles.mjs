// Each Med Ref's own batch and the search with any words, checked as every kind of user, through the API and in Chrome: what each role
// finds, which batch controls each one sees, and what each one is refused.
// Needs the API (4000) and the web app (5173) running, and the seed applied. Usage: node e2e/new-features-roles.mjs [screenshot-dir]
import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { B, F, H, PNG, call, closeBatch, login, loginAll, tag, today } from './payment-helpers.mjs';

const OUT = process.argv[2] ?? path.join(os.tmpdir(), 'reimsys-roles-shots');
fs.mkdirSync(OUT, { recursive: true });
const U = await loginAll();
U.manager = await login('manager@example.com');
const word = `roles${tag.split(' ').pop()}`;
let failed = 0;
const ok = (name, cond, extra = '') => { console.log(cond ? '  ok  ' : '  FAIL', name, cond ? '' : extra); if (!cond) failed++; };
const view = (c, r) => fetch(`${B}/receipts/${r.id}/evidence/${r.evidence[0].id}/file?mode=view`, { headers: H(c, false) });
const step = async (c, r, action) => {
  const res = await call(c, 'POST', `/receipts/${r.id}/${action}`, { version: r.version });
  if (res.s !== 200) throw new Error(`${action} failed ${res.s} ${JSON.stringify(res.d)}`);
  return res.d.receipt;
};
async function make(name, stage) {
  let r = (await call(U.ana, 'POST', '/receipts', { payee: `${name} ${word}`, receiptDate: today(), amount: 111, ...F })).d.receipt;
  const f = new FormData();
  f.append('files', new Blob([Buffer.concat([PNG, Buffer.from(name + word + Math.random())])], { type: 'image/png' }), 'receipt.png');
  r = (await (await fetch(`${B}/receipts/${r.id}/evidence`, { method: 'POST', headers: H(U.ana, false), body: f })).json()).receipt;
  if (stage === 'draft') return r;
  r = await step(U.ana, r, 'submit');
  if (stage === 'submitted') return r;
  await view(U.liza, r); r = await step(U.liza, r, 'check');
  if (stage === 'checked') return r;
  await view(U.paolo, r); return step(U.paolo, r, 'approve');
}

// One receipt by Ana at each step, all carrying the run's word, in a fresh batch of hers.
await closeBatch(U, 'ana');
const D = await make('Roles draft', 'draft');
const S = await make('Roles submitted', 'submitted');
const C = await make('Roles checked', 'checked');
const A = await make('Roles approved', 'approved');
const BX = S.batch;
const ref = { D: D.refNo, S: S.refNo, C: C.refNo, A: A.refNo };

// What each role should find with the run's word, and what they may do with Ana's batch.
const ROLES = [
  { key: 'ana', email: 'ana.reyes@example.com', label: 'Med Ref (owner)', finds: ['D', 'S', 'C', 'A'], encodes: true, owner: true, batches: false },
  { key: 'mark', email: 'mark.dc@example.com', label: 'another Med Ref', finds: [], encodes: true, batches: false },
  { key: 'liza', email: 'liza.santos@example.com', label: 'Checker', finds: ['S', 'C', 'A'], batches: true },
  { key: 'paolo', email: 'paolo.v@example.com', label: 'Approver', finds: ['C', 'A'], batches: true },
  { key: 'rica', email: 'accounting@example.com', label: 'Accounting', finds: ['A'], batches: true },
  { key: 'manager', email: 'manager@example.com', label: 'Admin', finds: ['S', 'C', 'A'], batches: true, overrides: true },
  { key: 'admin', email: 'admin@example.com', label: 'Super Admin', finds: ['S', 'C', 'A'], batches: true, overrides: true },
];

console.log('Through the API');
for (const r of ROLES) {
  const c = U[r.key];
  const items = (await call(c, 'GET', `/receipts?pageSize=100&q=${encodeURIComponent(word)}`)).d.items.map((x) => x.refNo);
  const found = Object.keys(ref).filter((k) => items.includes(ref[k]));
  ok(`${r.label}: the search finds exactly ${r.finds.join(', ') || 'nothing'}`, JSON.stringify(found) === JSON.stringify(r.finds), JSON.stringify(found));
  const two = (await call(c, 'GET', `/receipts?pageSize=100&q=${encodeURIComponent(`approved ${word}`)}`)).d.items.map((x) => x.refNo);
  ok(`${r.label}: "approved ${word}" narrows it to the approved one`, JSON.stringify(two) === JSON.stringify(r.finds.includes('A') ? [ref.A] : []), JSON.stringify(two));
  const own = await call(c, 'GET', '/batches/mine');
  ok(`${r.label}: ${r.encodes ? 'has' : 'has no'} batch of their own`, r.encodes ? own.s === 200 : own.s === 403, String(own.s));
  const bp = await call(c, 'GET', `/batches/${BX.id}`);
  const sees = r.owner || r.batches;
  ok(`${r.label}: ${sees ? 'opens' : 'cannot open'} Ana's batch`, sees ? bp.s === 200 : bp.s === 404, String(bp.s));
  if (sees) ok(`${r.label}: ${r.owner ? 'may' : 'may not'} close it`, bp.d.batch.canClose === !!r.owner);
  if (!r.owner) ok(`${r.label}: closing it is refused`, [403, 404].includes((await call(c, 'POST', `/batches/${BX.id}/close`, {})).s));
  const reopen = await call(c, 'POST', `/batches/${BX.id}/reopen`, {});
  ok(`${r.label}: ${r.overrides ? 'may reopen batches (this one is already open)' : 'cannot reopen batches'}`, r.overrides ? reopen.s === 409 : [403, 404].includes(reopen.s), String(reopen.s));
  const asked = await call(c, 'GET', '/batches/requests');
  ok(`${r.label}: ${r.overrides ? 'sees' : 'cannot see'} the requests`, r.overrides ? asked.s === 200 : asked.s === 403, String(asked.s));
}

console.log('\nIn Chrome');
const browser = await chromium.launch({ channel: 'chrome' });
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
const settle = (page) => page.waitForLoadState('networkidle').catch(() => {});
for (const r of ROLES) {
  const phone = r.key === 'ana' || r.key === 'rica';
  const page = await open(r.email, phone ? { width: 390, height: 844 } : undefined);
  // The search box on the receipts list.
  await page.goto('/receipts');
  await page.waitForSelector('input[aria-label="Search receipts"]');
  await page.fill('input[aria-label="Search receipts"]', word);
  await settle(page); await page.waitForTimeout(600); await settle(page);
  const text = await page.locator('main').innerText();
  const seen = Object.keys(ref).filter((k) => text.includes(ref[k]));
  ok(`${r.label}${phone ? ' (phone)' : ''}: the list search shows ${r.finds.join(', ') || 'nothing'}`, JSON.stringify(seen) === JSON.stringify(r.finds), JSON.stringify(seen));
  // The batch on a receipt this role can open.
  const target = r.finds.includes('S') ? S : r.finds.includes('A') ? A : null;
  if (target) {
    await page.goto(`/receipts/${target.id}`);
    await page.waitForSelector('.dh .meta');
    await settle(page);
    ok(`${r.label}: the batch code opens the batch`, (await page.locator(`.dh .meta a[href="/batches/${BX.id}"]`).count()) === 1);
  }
  const label = r.encodes ? 'My batch' : 'Batches';
  ok(`${r.label}: the menu says "${label}"`, (await page.locator(`nav a:visible:has-text("${label}")`).count()) >= 1);
  if (r.owner || r.batches) {
    await page.goto(`/batches/${BX.id}`);
    await page.waitForSelector('.dh h1');
    await settle(page);
    ok(`${r.label}: the batch page ${r.owner ? 'offers' : 'does not offer'} Close`, (await page.locator('[data-testid=close-batch]').count()) === (r.owner ? 1 : 0));
    ok(`${r.label}: the batch page ${r.owner ? 'says a draft is not submitted' : 'does not speak of drafts'}`, (await page.locator('[data-testid=waiting-drafts]').count()) === (r.owner ? 1 : 0));
  }
  ok(`${r.label}: nothing spills sideways`, await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await page.screenshot({ path: path.join(OUT, `${r.key}.png`), fullPage: false });
}
for (const { email, page } of pages) ok(`no errors in the page for ${email}`, page.errors.length === 0, page.errors.join(' | '));
await browser.close();
console.log(`\nScreenshots: ${OUT}`);
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
