// The withholding boxes in a real browser: the yellow second look (rate 12% = the VAT rate, Yes with nothing withheld, tax equal to the VAT),
// the net amount beside them, and the boxes of a row lining up whatever the length of their labels. Computer size for the alignment, phone for the rest.
// Needs the API (4000) and web app (5173). Usage: node e2e/tax-warnings-ui.mjs
import { chromium } from 'playwright';
import { ensureBatch, pastCode } from './form-helpers.mjs';

const stamp = Date.now();
const browser = await chromium.launch({ channel: 'chrome' });
let failed = 0;
const ok = (name, cond, x = '') => { console.log(cond ? '  ok  ' : '  FAIL', name, cond ? '' : x); if (!cond) failed++; };
const next = (p) => p.click('button:has-text("Next")');
const title = (p) => p.locator('.steph').innerText();
const radio = (p, name) => p.getByRole('radio', { name: new RegExp('^' + name) }).first().click();
const wh = (p, v) => p.getByRole('radiogroup', { name: 'Tax withheld' }).getByRole('radio', { name: new RegExp('^' + v) }).click();
const top = (loc) => loc.evaluate((e) => Math.round(e.getBoundingClientRect().top));
const notes = async (p, cls) => (await p.locator(`.note.${cls}`).allInnerTexts()).join(' | ');

for (const [label, size] of [['computer', { width: 1280, height: 900 }], ['phone', { width: 390, height: 800 }]]) {
  console.log('\n' + label);
  const ctx = await browser.newContext({ viewport: size, baseURL: process.env.WEB ?? 'http://localhost:5173' });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto('/'); await p.fill('input[type=email]', 'ana.reyes@example.com'); await p.fill('input[type=password]', 'Reimsys#2026'); await p.click('button[type=submit]'); await p.waitForSelector('.shell');
  await ensureBatch(p);

  await p.goto('/receipts/new'); await pastCode(p);
  await radio(p, 'Yes'); await next(p);
  await radio(p, 'No'); await next(p);
  await p.getByLabel('Invoice no.').fill('TW-' + stamp + label);
  await p.getByLabel('Vendor complete name').fill('Tax Warn ' + label + ' ' + stamp);
  await p.getByLabel('Vendor complete address').fill('Cebu City');
  await p.getByLabel('Vendor Tax ID No. (TIN)').fill('123456789 00000');
  await p.getByLabel(/Invoice gross amount/).fill('100');
  await radio(p, 'Service');
  await next(p);

  console.log(' VAT details');
  await radio(p, 'Vatable');
  await p.getByLabel(/^Vatable amount/).fill('89.29'); await p.getByLabel(/^VAT amount/).fill('10.71'); await p.getByLabel(/^VAT-exempt amount/).fill('0'); await p.getByLabel(/^Discount/).fill('0');
  if (label === 'computer') {
    ok('Vatable amount and VAT amount boxes are on the same line', (await top(p.getByLabel(/^Vatable amount/))) === (await top(p.getByLabel(/^VAT amount/))), `${await top(p.getByLabel(/^Vatable amount/))} vs ${await top(p.getByLabel(/^VAT amount/))}`);
    ok('VAT-exempt amount and Discount boxes are on the same line', (await top(p.getByLabel(/^VAT-exempt amount/))) === (await top(p.getByLabel(/^Discount/))), `${await top(p.getByLabel(/^VAT-exempt amount/))} vs ${await top(p.getByLabel(/^Discount/))}`);
  }
  ok('before Tax withheld is answered there is no net amount (it is not known yet)', (await p.locator('[data-testid=net-amount]').count()) === 0);
  await wh(p, 'Yes');
  await next(p);
  ok('on the withholding step', (await title(p)) === 'Tax withheld');
  const rate = p.getByLabel(/^Withholding tax rate/), amount = p.getByLabel(/^Withholding tax amount/);

  console.log(' The withholding boxes');
  await rate.fill('12'); await amount.fill('10.71');
  ok('12% with 10.71 (the VAT) is questioned in yellow, and says it is the VAT rate', /VAT rate/.test(await notes(p, 'warn')) && (await p.locator('.note.bad').count()) === 0, await notes(p, 'warn'));
  ok('the net amount is still worked out: 100.00 less 10.71 is 89.29', /89\.29/.test(await p.locator('[data-testid=net-amount]').innerText()));
  if (label === 'computer') ok('the rate and amount boxes are on the same line', (await top(rate)) === (await top(amount)), `${await top(rate)} vs ${await top(amount)}`);
  await rate.fill('0'); await amount.fill('0');
  ok('Yes with nothing withheld asks to check the rate and amount', /Check the rate and amount/.test(await notes(p, 'warn')), await notes(p, 'warn'));
  await rate.fill('2'); await amount.fill('1.79');
  ok('a usual rate with the right amount raises nothing', (await p.locator('.note').count()) === 0, await notes(p, 'warn') + await notes(p, 'bad'));
  ok('and the net amount is 98.21', /98\.21/.test(await p.locator('[data-testid=net-amount]').innerText()));
  await amount.fill('5');
  ok('an amount that is not the rate on the amount without VAT is still red and stops', (await p.locator('.note.bad').count()) === 1);
  await next(p);
  ok('so Next does not go on', (await title(p)) === 'Tax withheld');
  await rate.fill('12'); await amount.fill('10.71');
  await next(p);
  ok('a yellow note never stops the person', (await title(p)) !== 'Tax withheld');
  ok('no errors in the browser', errors.length === 0, errors.join(' | '));
  await ctx.close();
}
await browser.close();
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
