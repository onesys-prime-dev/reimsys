// A typed amount must never change by itself. Scrolling the mouse wheel over an amount box moves the page; the Up and Down arrows and the
// edge of the box (where its little buttons used to be) leave the figure alone. (A number box with the cursor in it steps its
// value on the wheel: a typed VAT of 12.00 became 11.98, within the rounding allowance, with no warning.) Every amount box of the form. Chrome.
// The same happened with the arrow keys and the little buttons. Needs the API (4000) and the web app (5173) running, and the seed applied. Usage: node e2e/amount-wheel-ui.mjs
import { chromium } from 'playwright';
import { pastCode } from './form-helpers.mjs';
import { checker } from './payment-helpers.mjs';

const { ok, done } = checker();
const vendor = 'Wheel test ' + Date.now().toString().slice(-6);
const browser = await chromium.launch({ channel: 'chrome' });
// A short window, so every page of the form has something to scroll.
const page = await (await browser.newContext({ viewport: { width: 1280, height: 520 }, baseURL: process.env.WEB ?? 'http://localhost:5173' })).newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto('/');
await page.fill('input[type=email]', 'mark.dc@example.com');
await page.fill('input[type=password]', 'Reimsys#2026');
await page.click('button[type=submit]');
await page.waitForSelector('.shell');

const next = () => page.click('.card button:has-text("Next")');
const scrolled = () => page.evaluate(() => (document.querySelector('.main')?.scrollTop ?? 0) + window.scrollY);

/** Types the figure, then turns the wheel over the box, both ways. */
async function wheel(name, label, value) {
  const box = page.getByLabel(label);
  await box.fill('');
  await box.pressSequentially(value);
  for (const [way, delta] of [['down', 100], ['up', -100]]) {
    await box.click();
    const at = await box.boundingBox();
    await page.mouse.move(at.x + 40, at.y + at.height / 2);
    await page.mouse.wheel(0, delta);
    await page.mouse.wheel(0, delta);
    await page.waitForTimeout(250);
    ok(`${name}: ${value} stays as typed after scrolling ${way}`, (await box.inputValue()) === value);
  }
  await box.click();
  for (const key of ['ArrowDown', 'ArrowDown', 'ArrowUp']) await box.press(key);
  ok(`${name}: ${value} stays as typed after the arrow keys`, (await box.inputValue()) === value);
  const b = await box.boundingBox();
  for (const [dx, dy] of [[14, b.height - 12], [22, b.height - 12], [14, 12], [14, b.height - 12]]) await page.mouse.click(b.x + b.width - dx, b.y + dy);
  ok(`${name}: ${value} stays as typed after clicking the edge of the box`, (await box.inputValue()) === value);
}

await page.goto('/receipts/new');
await pastCode(page);
await page.getByRole('radio', { name: /^Yes/ }).first().click(); await next();
await page.getByRole('radio', { name: /^No/ }).first().click(); await next(); // not under the company, so no company check
await page.getByLabel(/Invoice no/).fill('123');
await page.getByLabel('Vendor complete name').fill(vendor);
await page.getByLabel('Vendor complete address').fill('Cebu');
await page.getByLabel(/Vendor Tax ID/).first().pressSequentially('00012345600000');
await page.getByRole('radio', { name: /^Service/ }).click();
await wheel('Gross amount', /Invoice gross amount/, '112.00');
await next();

await page.getByRole('radio', { name: /^Vatable/ }).click();
await wheel('Vatable amount', /^Vatable amount/, '100.00');
await wheel('VAT amount', /^VAT amount/, '12.00');
await wheel('VAT-exempt amount', /^VAT-exempt amount/, '0.00');
await wheel('Discount', /^Discount/, '0.00');

const vat = page.getByLabel(/^VAT amount/);
await page.evaluate(() => { document.querySelector('.main')?.scrollTo({ top: 0 }); window.scrollTo({ top: 0 }); });
await vat.click();
const before = await scrolled();
const at = await vat.boundingBox();
await page.mouse.move(at.x + 40, at.y + at.height / 2);
await page.mouse.wheel(0, 200);
await page.waitForTimeout(400);
ok('the page still scrolls when the wheel is over the box', (await scrolled()) > before);

await page.getByRole('radio', { name: /^Yes/ }).last().click(); // Tax withheld
await next();
await wheel('Withholding rate', /^Withholding tax rate/, '2');
await wheel('Withholding amount', /^Withholding tax amount/, '2.00');

// The unfinished form this made is thrown away.
await page.waitForTimeout(1500);
await page.evaluate(async (name) => {
  const h = { 'x-requested-with': 'reimsys' };
  for (const d of (await (await fetch('/api/form-drafts', { headers: h })).json()).drafts) if (d.vendor === name) await fetch('/api/form-drafts/' + d.id, { method: 'DELETE', headers: h });
}, vendor);
ok('no browser errors', errors.length === 0);
await browser.close();
done();
