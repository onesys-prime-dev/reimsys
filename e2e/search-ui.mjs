// Drives the Receipts search in Chrome: a receipt is found from any words on it, and a word that is not on it leaves it out.
// Needs the API (4000) and the web app (5173) running, and the seed applied. Usage: node e2e/search-ui.mjs [screenshot-dir]
import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { B, F, H, PNG, call, checker, loginAll, tag, today } from './payment-helpers.mjs';

const OUT = process.argv[2] ?? path.join(os.tmpdir(), 'reimsys-search-shots');
fs.mkdirSync(OUT, { recursive: true });
const { ok, done } = checker();
const U = await loginAll();
const word = tag.split(' ').pop();
let D = (await call(U.ana, 'POST', '/receipts', { payee: `Search UI ${tag}`, receiptDate: today(), amount: 345.6, ...F, reasonForSpending: `Seminar kit for Pasig ${word}` })).d.receipt;
const f = new FormData();
f.append('files', new Blob([Buffer.concat([PNG, Buffer.from(tag + Math.random())])], { type: 'image/png' }), 'receipt.png');
D = (await (await fetch(`${B}/receipts/${D.id}/evidence`, { method: 'POST', headers: H(U.ana, false), body: f })).json()).receipt;
await call(U.ana, 'POST', `/receipts/${D.id}/submit`, { version: D.version });

const browser = await chromium.launch({ channel: 'chrome' });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, baseURL: process.env.WEB ?? 'http://localhost:5173' });
const admin = await ctx.newPage();
const errors = [];
admin.on('pageerror', (e) => errors.push(String(e)));
await admin.goto('/');
await admin.fill('input[type=email]', 'admin@example.com');
await admin.fill('input[type=password]', 'Reimsys#2026');
await admin.click('button[type=submit]');
await admin.waitForSelector('.shell');

await admin.goto('/receipts');
await admin.fill('input[aria-label="Search receipts"]', `seminar ${word} 345.60`);
await admin.waitForSelector(`text=${D.refNo}`, { timeout: 15_000 }).catch(() => {});
ok('words from the reason plus the amount find it', await admin.locator(`text=${D.refNo}`).first().isVisible());
ok('the box says it searches anything', (await admin.locator('input[aria-label="Search receipts"]').getAttribute('placeholder')).startsWith('Search anything'));
await admin.fill('input[aria-label="Search receipts"]', `seminar ${word} unicorn`);
await admin.waitForFunction((ref) => !document.body.innerText.includes(ref), D.refNo, { timeout: 15_000 }).catch(() => {});
ok('a word that is not on it leaves it out', !(await admin.locator(`text=${D.refNo}`).count()));
await admin.screenshot({ path: path.join(OUT, 'search.png'), fullPage: true });
ok('no browser errors', errors.length === 0);
await browser.close();
done();
