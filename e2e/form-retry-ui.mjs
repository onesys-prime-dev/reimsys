// A new receipt whose photo upload or submit fails is not made a second time when the button is pressed again, and a photo already uploaded is not
// sent twice. A server that stops answering for a moment never makes a receipt or an unfinished form look missing.
// Needs the API (4000) and the web app (5173), and the seed applied. Usage: node e2e/form-retry-ui.mjs
import { chromium } from 'playwright';
import { F, PNG, call, login, tag, today } from './payment-helpers.mjs';
import { pastCode } from './form-helpers.mjs';

const ana = await login('ana.reyes@example.com');
const browser = await chromium.launch({ channel: 'chrome' });
let failed = 0;
const ok = (name, cond, extra = '') => { console.log(cond ? '  ok  ' : '  FAIL', name, cond ? '' : extra); if (!cond) failed++; };
const errors = [];
const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: process.env.WEB ?? 'http://localhost:5173' });
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(String(e)));
await p.goto('/');
await p.fill('input[type=email]', 'ana.reyes@example.com');
await p.fill('input[type=password]', 'Reimsys#2026');
await p.click('button[type=submit]');
await p.waitForSelector('.shell');

const made = async (vendor) => (await call(ana, 'GET', `/receipts?pageSize=50&q=${encodeURIComponent(`"${vendor}"`)}`)).d.items;
const forms = async (vendor) => (await call(ana, 'GET', '/form-drafts')).d.drafts.filter((d) => d.vendor === vendor);
const next = () => p.click('.card button:has-text("Next")');
const submit = () => p.click('button:has-text("Submit for checking")');
async function fillNew(vendor) {
  await p.goto('/receipts/new');
  await pastCode(p);
  await p.getByRole('radio', { name: /^No/ }).first().click(); // "With BIR-registered invoice?"
  await next();
  await p.getByLabel('Vendor complete name').fill(vendor);
  await p.getByLabel('Vendor complete address').fill('Cebu');
  await p.getByLabel(/Amount paid to vendor/).fill('77');
  await next();
  await p.getByLabel('Specific reason for spending').fill('Retry test');
  await p.getByRole('radio', { name: /^Fuel/ }).first().click();
  await p.getByLabel('Choose where to charge').selectOption({ index: 1 });
  await next();
  await p.setInputFiles('input[type=file][multiple]', { name: 'retry.png', mimeType: 'image/png', buffer: Buffer.concat([PNG, Buffer.from(vendor + Math.random())]) });
}
/** The next request matching the address fails, once, as a lost connection would. */
const failOnce = async (pattern) => { let n = 0; await p.route(pattern, (route) => (route.request().method() === 'POST' && n++ === 0 ? route.abort() : route.continue())); };
const finish = async () => { await submit(); await p.waitForURL(/\/receipts\/\d+$/, { timeout: 15_000 }).catch(() => undefined); };

for (const [label, pattern, filesAfterFail] of [['the photo upload', '**/api/receipts/*/evidence', 'Ready to upload'], ['the submit', '**/api/receipts/*/submit', 'Saved']]) {
  console.log(`\nWhen ${label} fails`);
  const vendor = `Retry ${label.split(' ').pop()} ${tag}`;
  await fillNew(vendor);
  await failOnce(pattern);
  await submit();
  await p.waitForSelector('.toast');
  await p.waitForTimeout(1500);
  ok('one draft receipt exists', (await made(vendor)).length === 1);
  ok('the form stays open on the last step', (await p.locator('.steph').innerText().catch(() => '')) === 'Proof and review');
  ok(`the photo is still there (${filesAfterFail})`, (await p.locator('.files').innerText().catch(() => '')).includes(filesAfterFail));
  await finish();
  const after = await made(vendor);
  ok('pressing again sends that same receipt, and makes no second one', after.length === 1 && after[0].status === 'submitted', JSON.stringify(after.map((r) => [r.refNo, r.status])));
  const full = (await call(ana, 'GET', `/receipts/${after[0].id}`)).d.receipt;
  ok('with one copy of the photo', full.evidence.length === 1, `${full.evidence.length} files`);
  ok('and no unfinished form is left over', (await forms(vendor)).length === 0);
  await p.unroute(pattern);
  // Tidy up: take back every receipt this part made.
  for (const r of await made(vendor)) {
    const now = (await call(ana, 'GET', `/receipts/${r.id}`)).d.receipt;
    if (now.status === 'submitted') await call(ana, 'POST', `/receipts/${r.id}/withdraw`, { version: now.version });
    await call(ana, 'DELETE', `/receipts/${r.id}`);
  }
  for (const d of await forms(vendor)) await call(ana, 'DELETE', `/form-drafts/${d.id}`);
}
console.log('\nWhen the server refuses the submit because of the batch, after the receipt was created');
const refusedVendor = `Retry refused ${tag}`;
await fillNew(refusedVendor);
let refusals = 0;
await p.route('**/api/receipts/*/submit', (route) => (refusals++ === 0 ? route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: { code: 'BATCH_FULL', message: 'Batch B-TEST is full. Nothing was submitted. Choose another batch, or none, then submit again.' } }) }) : route.continue()));
await submit();
await p.waitForSelector('[data-testid=batch-question]', { timeout: 15_000 }).catch(() => undefined);
await p.waitForTimeout(1000);
ok('it goes back to the reimbursement code and says why', /Batch B-TEST is full/.test(await p.locator('[data-testid=batch-question]').innerText().catch(() => '')));
ok('one draft receipt exists', (await made(refusedVendor)).length === 1);
for (let i = 0; i < 10 && !(await p.locator('.review').count()); i++) await next();
await finish();
const sentOnce = await made(refusedVendor);
ok('pressing again sends that same receipt', sentOnce.length === 1 && sentOnce[0].status === 'submitted', JSON.stringify(sentOnce.map((r) => [r.refNo, r.status])));
await p.unroute('**/api/receipts/*/submit');
for (const r of sentOnce) {
  const now = (await call(ana, 'GET', `/receipts/${r.id}`)).d.receipt;
  if (now.status === 'submitted') await call(ana, 'POST', `/receipts/${r.id}/withdraw`, { version: now.version });
  await call(ana, 'DELETE', `/receipts/${r.id}`);
}
for (const d of await forms(refusedVendor)) await call(ana, 'DELETE', `/form-drafts/${d.id}`);
/** A server that is restarting: a gateway page instead of an answer. */
const gateway = (route) => route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>502 Bad Gateway</h1>' });
const mainText = async () => (await p.locator('main').innerText()).replace(/\s+/g, ' ');
const tidy = async (vendor) => {
  for (const r of await made(vendor)) {
    const now = (await call(ana, 'GET', `/receipts/${r.id}`)).d.receipt;
    if (now.status === 'submitted') await call(ana, 'POST', `/receipts/${r.id}/withdraw`, { version: now.version });
    await call(ana, 'DELETE', `/receipts/${r.id}`);
  }
  for (const d of await forms(vendor)) await call(ana, 'DELETE', `/form-drafts/${d.id}`);
};

console.log('\nWhen the server stops answering in the middle of a submit');
const downVendor = `Retry down ${tag}`;
await fillNew(downVendor);
await p.waitForTimeout(1200); // the unfinished form is saved
let down = false, went = false;
await p.route('**/api/**', (route) => {
  if (!went && route.request().method() === 'POST' && /\/evidence$/.test(route.request().url())) down = went = true; // it goes down once, at the first upload
  return down ? gateway(route) : route.continue();
});
await submit();
await p.waitForTimeout(8000);
ok('the form is still there, and nothing says the receipt was not found', !/not found/i.test(await mainText()) && (await p.locator('.steph').innerText().catch(() => '')) === 'Proof and review', (await mainText()).slice(0, 200));
ok('with the photo still waiting to be sent', (await p.locator('.files').innerText().catch(() => '')).includes('Ready to upload'));
down = false;
await p.waitForTimeout(7000); // the page asks again by itself
await finish();
const afterDown = await made(downVendor);
ok('once the server is back, pressing again sends that one receipt', afterDown.length === 1 && afterDown[0].status === 'submitted', JSON.stringify(afterDown.map((r) => [r.refNo, r.status])));
ok('with its photo', afterDown.length === 1 && (await call(ana, 'GET', `/receipts/${afterDown[0].id}`)).d.receipt.evidence.length === 1);
ok('and the unfinished form from before is gone', (await forms(downVendor)).length === 0, JSON.stringify(await forms(downVendor)));
await p.unroute('**/api/**');
await tidy(downVendor);

/** The server does the work, but its answer never arrives (the first time only). */
const loseReplyOnce = async (pattern) => { let n = 0; await p.route(pattern, async (route) => { if (route.request().method() !== 'POST' || n++ > 0) return route.continue(); await route.fetch(); return route.abort(); }); };
for (const [label, pattern] of [['creating the receipt', /\/api\/receipts$/], ['sending the photo', /\/api\/receipts\/\d+\/evidence$/], ['submitting', /\/api\/receipts\/\d+\/submit$/]]) {
  console.log(`\nWhen the server's answer to ${label} never arrives`);
  const vendor = `Retry lost ${label.split(' ')[0]} ${tag}`;
  await fillNew(vendor);
  await p.waitForTimeout(1200);
  await loseReplyOnce(pattern);
  await submit();
  await p.waitForTimeout(3000);
  if (await p.locator('button:has-text("Submit for checking")').count()) await finish();
  await p.waitForTimeout(500);
  const after = await made(vendor);
  ok('there is exactly one receipt, and it is submitted', after.length === 1 && after[0].status === 'submitted', JSON.stringify([after.map((r) => [r.refNo, r.status]), await p.locator('.toast').allInnerTexts()]));
  ok('with one copy of the photo', after.length > 0 && (await call(ana, 'GET', `/receipts/${after[0].id}`)).d.receipt.evidence.length === 1);
  ok('and its page is open', /\/receipts\/\d+$/.test(p.url()), p.url());
  ok('with no unfinished form left over', (await forms(vendor)).length === 0, JSON.stringify(await forms(vendor)));
  await p.unroute(pattern);
  await tidy(vendor);
}

console.log('\nWhen the answer is lost and the page is then reloaded');
const again = `Retry reload ${tag}`;
await fillNew(again);
await p.waitForTimeout(1200);
await loseReplyOnce(/\/api\/receipts$/);
await submit();
await p.waitForTimeout(2500);
await p.reload();
await p.waitForSelector('[data-testid=draft-restored]');
await p.getByLabel(/Description/).waitFor({ timeout: 3000 }).catch(() => undefined);
for (let i = 0; i < 10 && !(await p.locator('.review').count()); i++) await next();
await p.setInputFiles('input[type=file][multiple]', { name: 'again.png', mimeType: 'image/png', buffer: Buffer.concat([PNG, Buffer.from(again + Math.random())]) });
await finish();
const once = await made(again);
ok('continuing the unfinished form sends the receipt made the first time, not a second one', once.length === 1 && once[0].status === 'submitted', JSON.stringify(once.map((r) => [r.refNo, r.status])));
await p.unroute(/\/api\/receipts$/);
await tidy(again);

console.log('\nThe server itself');
const key = [...Array(32)].map(() => Math.floor(Math.random() * 16).toString(16)).join('');
const body = { payee: `Retry same ${tag}`, receiptDate: today(), amount: 33, ...F, requestKey: key };
const burst = await Promise.all(Array.from({ length: 8 }, () => call(ana, 'POST', '/receipts', body)));
ok('eight copies of one request at once make one receipt', new Set(burst.map((r) => r.d?.receipt?.id)).size === 1 && burst.every((r) => r.s === 200 || r.s === 201) && (await made(body.payee)).length === 1, JSON.stringify(burst.map((r) => [r.s, r.d?.receipt?.id, r.d?.error?.code])));
const other = await call(await login('mark.dc@example.com'), 'POST', '/receipts', body);
ok('another person using the same key gets their own receipt, never this one', other.s === 201 && other.d.receipt.id !== burst[0].d.receipt.id);
await call(ana, 'DELETE', `/receipts/${burst[0].d.receipt.id}`);
const afresh = await call(ana, 'POST', '/receipts', body);
ok('once that draft is deleted, the same key makes a new one', afresh.s === 201 && afresh.d.receipt.id !== burst[0].d.receipt.id, JSON.stringify([afresh.s, afresh.d?.error]));
await call(ana, 'DELETE', `/receipts/${afresh.d.receipt.id}`);
await call(await login('mark.dc@example.com'), 'DELETE', `/receipts/${other.d.receipt.id}`);
ok('a key that is not one is refused', (await call(ana, 'POST', '/receipts', { ...body, requestKey: 'x' })).s === 400);

console.log('\nWhen a receipt cannot be loaded for a moment');
const held = (await call(ana, 'POST', '/receipts', { payee: `Retry held ${tag}`, receiptDate: today(), amount: 12, ...F })).d.receipt;
const one = new RegExp(`/api/receipts/${held.id}$`);
for (const [label, address, back] of [['its page', `/receipts/${held.id}`, '.dh h1'], ['its form', `/receipts/${held.id}/edit`, '.steps']]) {
  await p.route(one, gateway);
  await p.goto(address);
  await p.waitForSelector('text=could not be loaded', { timeout: 10_000 }).catch(() => undefined);
  ok(`${label} says it could not be loaded, not that it is missing`, /could not be loaded/.test(await mainText()) && !/not found/i.test(await mainText()), (await mainText()).slice(0, 200));
  await p.unroute(one);
  await p.getByRole('button', { name: 'Try again' }).click({ timeout: 3000 }).catch(() => undefined);
  ok(`and opens when tried again`, await p.waitForSelector(back, { timeout: 10_000 }).then(() => true, () => false));
}
await p.goto(`/receipts/${held.id}`);
await p.waitForSelector('.dh h1');
await p.route(one, gateway);
await p.route('**/api/receipts/*/submit', gateway);
await submit(); // fails (it has no photo, and the server is not answering): the page reloads the receipt, which fails too
await p.waitForTimeout(2500);
ok('a receipt already on screen stays there when reloading it fails', (await p.locator('.dh h1').count()) === 1 && !/not found/i.test(await mainText()), (await mainText()).slice(0, 200));
await p.unroute(one);
await p.unroute('**/api/receipts/*/submit');
await call(ana, 'DELETE', `/receipts/${held.id}`);
await p.goto('/receipts/99999999');
await p.waitForSelector('text=not found', { timeout: 10_000 }).catch(() => undefined);
ok('a receipt that really is not there still says so', /not found/i.test(await mainText()));

console.log('\nWhen an unfinished form cannot be loaded for a moment');
const kept = (await call(ana, 'PUT', '/form-drafts', { step: 0, data: { payee: `Retry kept ${tag}` } })).d.draft;
const theForm = new RegExp(`/api/form-drafts/${kept.id}$`);
await p.route(theForm, gateway);
await p.goto(`/receipts/new?draft=${kept.id}`);
await p.waitForSelector('text=could not be loaded', { timeout: 10_000 }).catch(() => undefined);
ok('it says so, and keeps the form\'s address', /could not be loaded/.test(await mainText()) && p.url().includes(`draft=${kept.id}`), (await mainText()).slice(0, 200));
await p.unroute(theForm);
await p.getByRole('button', { name: 'Try again' }).click({ timeout: 3000 }).catch(() => undefined);
ok('and opens when tried again', await p.waitForSelector('[data-testid=draft-restored]', { timeout: 10_000 }).then(() => true, () => false));
await call(ana, 'DELETE', `/form-drafts/${kept.id}`);
ok('no errors in the browser', errors.length === 0, errors.join(' | '));
await browser.close();
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
