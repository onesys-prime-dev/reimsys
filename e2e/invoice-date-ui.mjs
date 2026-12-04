// The invoice date of a new form is today where the person is. Early in the morning in the Philippines the UTC date is still yesterday, which
// used to be filled in, with today not choosable. Needs the API (4000) and web app (5173). Usage: node e2e/invoice-date-ui.mjs
import { chromium } from 'playwright';
import { pastCode } from './form-helpers.mjs';

const browser = await chromium.launch({ channel: 'chrome' });
let failed = 0;
const ok = (name, cond, x = '') => { console.log(cond ? '  ok  ' : '  FAIL', name, cond ? '' : x); if (!cond) failed++; };
const BASE = process.env.WEB ?? 'http://localhost:5173';

// 2:00 in the morning in Manila on the day that is "today" in UTC right now, so the UTC date at that moment is the day before.
const day = new Date().toISOString().slice(0, 10);
const twoInTheMorning = new Date(new Date(`${day}T02:00:00+08:00`).getTime());

const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: BASE, timezoneId: 'Asia/Manila' });
const p = await ctx.newPage();
await p.clock.setFixedTime(twoInTheMorning);
await p.goto('/');
await p.fill('input[type=email]', 'ana.reyes@example.com');
await p.fill('input[type=password]', 'Reimsys#2026');
await p.click('button[type=submit]');
await p.waitForSelector('.shell');
await p.goto('/receipts/new');
await pastCode(p);
await p.getByRole('radio', { name: /^No/ }).first().click();
await p.click('button:has-text("Next")');
const date = p.locator('input[type=date]');
await date.waitFor();
const filled = await date.inputValue();
const latest = await date.getAttribute('max');
ok('today in Manila is filled in', filled === day, `${filled}, today is ${day}`);
ok('and today can be chosen', latest === day, `latest choosable is ${latest}`);
await p.getByLabel('Vendor complete name').fill('Date check');
await p.waitForFunction(() => /All changes saved/.test(document.querySelector('[data-testid=draft-status]')?.textContent ?? ''), null, { timeout: 8000 });
// Remove the unfinished form this run made.
await p.evaluate(async () => {
  const { drafts } = await (await fetch('/api/form-drafts')).json();
  for (const d of drafts.filter((x) => x.vendor === 'Date check')) await fetch('/api/form-drafts/' + d.id, { method: 'DELETE', headers: { 'x-requested-with': 'reimsys' } });
});
await browser.close();
console.log(failed ? `\n${failed} FAILED` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
