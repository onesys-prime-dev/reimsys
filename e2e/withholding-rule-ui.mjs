// Business transaction decides "Tax withheld?": Product is No, Service and Rental are Yes. The answer is pre-set, the other one is
// refused with a message, and an answer the person gave is never overwritten. Needs the API and web app (WEB=... to point elsewhere).
// Usage: node e2e/withholding-rule-ui.mjs
import { chromium } from 'playwright';
import { chooseCharge, ensureBatch, pastCode } from './form-helpers.mjs';

const stamp = Date.now();
const browser = await chromium.launch({ channel: 'chrome' });
let failed = 0;
const ok = (name, cond, x = '') => { console.log(cond ? '  ok  ' : '  FAIL', name, cond ? '' : x); if (!cond) failed++; };

const next = (p) => p.click('button:has-text("Next")');
const back = (p) => p.click('button:has-text("Back")');
const title = (p) => p.locator('.steph').innerText();
const radio = (p, name) => p.getByRole('radio', { name: new RegExp('^' + name) }).first().click();
const group = (p, g, v) => p.getByRole('radiogroup', { name: g }).getByRole('radio', { name: new RegExp('^' + v) });
const checked = async (p, g) => (await p.getByRole('radiogroup', { name: g }).locator('[aria-checked=true]').allInnerTexts()).map((t) => t.trim().split('\n')[0]);
const errs = async (p) => (await p.locator('.err, [data-testid=wht-rule-bad]').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());

const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, baseURL: process.env.WEB ?? 'http://localhost:5173' });
const p = await ctx.newPage();
const pageErrors = [];
p.on('pageerror', (e) => pageErrors.push(String(e)));
await p.goto('/'); await p.fill('input[type=email]', 'ana.reyes@example.com'); await p.fill('input[type=password]', 'Reimsys#2026'); await p.click('button[type=submit]'); await p.waitForSelector('.shell');
await ensureBatch(p);

await p.goto('/receipts/new'); await pastCode(p);
await radio(p, 'Yes'); await next(p);
await radio(p, 'No'); await next(p); // not under the company
await p.getByLabel('Invoice no.').fill('WR-' + stamp);
await p.getByLabel('Vendor complete name').fill('Withholding Rule ' + stamp);
await p.getByLabel('Vendor complete address').fill('Cebu City');
await p.getByLabel('Vendor Tax ID No. (TIN)').fill('123456789 00000');
await p.getByLabel(/Invoice gross amount/).fill('1120');
ok('Business transaction offers Product, Service and Rental', (await p.getByRole('radiogroup', { name: 'Business transaction' }).getByRole('radio').allInnerTexts()).map((t) => t.trim()).join('|') === 'Product|Service|Rental');

const toVat = async (type) => { await radio(p, type); await next(p); return title(p); };
const fillVat = async () => {
  await radio(p, 'Vatable');
  await p.getByLabel(/^Vatable amount/).fill('1000'); await p.getByLabel(/^VAT amount/).fill('120'); await p.getByLabel(/^VAT-exempt amount/).fill('0'); await p.getByLabel(/^Discount/).fill('0');
};

console.log('\nPre-set from the type');
ok('Product goes to the VAT step', (await toVat('Product')) === 'VAT details');
ok('Tax withheld is already No', (await checked(p, 'Tax withheld')).join() === 'No', (await checked(p, 'Tax withheld')).join());
ok('and says so', /Tax withheld is No\s+The business transaction is Product\./.test(await p.getByTestId('wht-rule-hint').innerText()));
ok('with no error', (await errs(p)).length === 0, (await errs(p)).join('|'));
await back(p);
ok('Service: Tax withheld becomes Yes', (await toVat('Service')) === 'VAT details' && (await checked(p, 'Tax withheld')).join() === 'Yes', (await checked(p, 'Tax withheld')).join());
await back(p);
ok('Rental: Tax withheld stays Yes', (await toVat('Rental')) === 'VAT details' && (await checked(p, 'Tax withheld')).join() === 'Yes');
await back(p);
ok('back to Product: Tax withheld follows to No', (await toVat('Product')) === 'VAT details' && (await checked(p, 'Tax withheld')).join() === 'No');

console.log('\nThe other answer is refused');
await fillVat();
await group(p, 'Tax withheld', 'Yes').click();
ok('Product with Yes shows the message at once', (await errs(p)).some((t) => /must be No The business transaction is Product\. If that is not right/i.test(t)), (await errs(p)).join('|'));
ok('the grey hint is replaced by the message, not shown with it', (await p.getByTestId('wht-rule-hint').count()) === 0);
await next(p);
ok('and cannot go on', (await title(p)) === 'VAT details');
ok('the message is shown once, also after trying to go on', (await errs(p)).filter((t) => /must be No/i.test(t)).length === 1, (await errs(p)).join('|'));
await group(p, 'Tax withheld', 'No').click();
ok('answering No clears it', (await errs(p)).length === 0, (await errs(p)).join('|'));
await next(p);
ok('and goes on to the reason for spending', (await title(p)) === 'Reason for spending');
await back(p); await back(p);

console.log('\nAn answer the person gave is kept');
await toVat('Service'); // pre-set Yes
await group(p, 'Tax withheld', 'No').click();
ok('Service with No shows the message', (await errs(p)).some((t) => /must be Yes The business transaction is Service/i.test(t)), (await errs(p)).join('|'));
await next(p);
ok('and cannot go on', (await title(p)) === 'VAT details');
await back(p);
await toVat('Rental');
ok('changing to Rental keeps their No', (await checked(p, 'Tax withheld')).join() === 'No', (await checked(p, 'Tax withheld')).join());
ok('and still shows the message, now for a rental', (await errs(p)).some((t) => /must be Yes The business transaction is Rental/i.test(t)), (await errs(p)).join('|'));
await group(p, 'Tax withheld', 'Yes').click();
ok('Yes clears it', (await errs(p)).length === 0);

console.log('\nYes adds the Tax withheld step and the rest of the form works');
await next(p);
ok('Rental with Yes goes to the Tax withheld step', (await title(p)) === 'Tax withheld', await title(p));
await p.getByLabel(/^Withholding tax rate/).fill('2'); await p.getByLabel(/^Withholding tax amount/).fill('20');
await next(p);
ok('then the reason for spending', (await title(p)) === 'Reason for spending');
await p.getByLabel('Specific reason for spending').fill('Monthly clinic space'); await chooseCharge(p); await p.getByRole('radio', { name: /^Fuel/ }).first().click();
await next(p);
ok('then proof and review', (await title(p)) === 'Proof and review');
ok('no browser errors', pageErrors.length === 0, pageErrors.join('|'));

await browser.close();
console.log(failed ? `\n${failed} FAILED` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
