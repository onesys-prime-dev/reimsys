// The net amount (invoice gross less tax withheld and discount) is what gets paid. Follows it through every place money is shown, asked
// for or recorded, and checks the VAT figures that must not slip through (11.98 for 12.00). Chrome. Needs the API and the web app
// (API, WEB), the test database (MYSQL, for the emails and files it made), the seed, and the Settings at their defaults. No mail server:
// nothing is sent. Run it on a freshly seeded test database. Usage: node e2e/net-amount.mjs [screenshot-dir]
import { chromium } from 'playwright';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { B, F, H, PNG, call, checker, closeBatch, loginAll, pay, tag, today } from './payment-helpers.mjs';

const OUT = process.argv[2] ?? path.join(os.tmpdir(), 'reimsys-net-shots');
fs.mkdirSync(OUT, { recursive: true });
const { ok, done } = checker();
const U = await loginAll();
const sql = (q) => {
  const r = spawnSync(process.env.MYSQL ?? 'C:/xampp/mysql/bin/mysql.exe', ['-uroot', 'reimsys', '--default-character-set=utf8mb4', '-N', '-B', '--raw', '-e', q], { encoding: 'utf8', maxBuffer: 1 << 24 });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const cents = (n) => Math.round(Number(n) * 100);
const total = (list) => list.reduce((s, n) => s + cents(n), 0) / 100;
const BIR = (n, extra) => ({ receiptDate: today(), ...F, birInvoice: true, invoiceUnderCompany: false, invoiceNo: `NET-${n}-${Date.now()}`, vendorTin: '123-456-789-00000', transactionType: 'product', vatType: 'vatable', vatExemptAmount: 0, discountAmount: 0, ...extra });
const wilson = { amount: 112, vatableAmount: 100, vatAmount: 12, transactionType: 'service', withheld: true, whtRate: 2, whtAmount: 2 };

async function make(name, extra) {
  const res = await call(U.ana, 'POST', '/receipts', { payee: `${name} ${tag}`, ...BIR(name, extra) });
  if (!res.d?.receipt) return { refused: res };
  const f = new FormData();
  f.append('files', new Blob([Buffer.concat([PNG, Buffer.from(name + tag + Math.random())])], { type: 'image/png' }), 'receipt.png');
  return (await (await fetch(`${B}/receipts/${res.d.receipt.id}/evidence`, { method: 'POST', headers: H(U.ana, false), body: f })).json()).receipt;
}
const act = async (c, r, action, extra = {}) => { const res = await call(c, 'POST', `/receipts/${r.id}/${action}`, { version: r.version, ...extra }); return { res, r: res.d?.receipt }; };
const view = (c, r) => fetch(`${B}/receipts/${r.id}/evidence/${r.evidence[0].id}/file?mode=view`, { headers: H(c, false) });
const submit = async (r) => (await act(U.ana, r, 'submit')).r;
async function decide(r) {
  await view(U.liza, r);
  r = (await act(U.liza, r, 'check', { seen: { company: true, tin: true, address: true } })).r;
  await view(U.paolo, r);
  return (await act(U.paolo, r, 'approve')).r;
}
const approve = async (r) => decide(await submit(r));
const fresh = async (r, c = U.ana) => (await call(c, 'GET', `/receipts/${r.id}`)).d.receipt;
const textOf = async (url, cookie) => Buffer.from(await (await fetch(B + url, { headers: H(cookie, false) })).arrayBuffer());
/** The words in a PDF: its streams are compressed, and the text in them is written as hex. */
const pdfText = (buf) => {
  let out = '', at = 0;
  const s = buf.toString('latin1');
  while ((at = s.indexOf('stream\n', at)) >= 0) {
    const end = s.indexOf('endstream', at);
    try { const body = zlib.inflateSync(buf.subarray(at + 7, end)).toString('latin1'); for (const line of body.split('\n')) if (/TJ|Tj/.test(line)) out += [...line.matchAll(/<([0-9a-fA-F]+)>/g)].map((m) => Buffer.from(m[1], 'hex').toString('latin1')).join('') + '\n'; } catch { /* not text */ }
    at = end + 9;
  }
  return out;
};
const csv = (buf) => buf.toString('utf8').replace(/^﻿/, '').trim().split('\r\n').map((l) => [...l.matchAll(/("(?:[^"]|"")*"|[^,]*)(,|$)/g)].map((m) => m[1].replace(/^"|"$/g, '')));
const rowOf = (rows, ref) => rows.find((r) => r.includes(ref));
async function documentOf(r) {
  let doc = null;
  for (let i = 0; i < 60 && doc?.status !== 'ready'; i++) { doc = (await fresh(r)).document; if (doc?.status !== 'ready') await wait(500); }
  const file = await textOf(`/documents/${doc.id}/file`, U.ana);
  return { text: pdfText(file), pages: (file.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length };
}
/** The words of the newest email of a kind that mentions `has`, to one address. */
const email = (template, to, has) => sql(`SELECT body FROM emaillog WHERE template='${template}' AND toEmail='${to}' AND body LIKE '%${has}%' ORDER BY id DESC LIMIT 1`).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const RICA = 'accounting@example.com', ANA = 'ana.reyes@example.com';

/* ---- what is refused ---- */
for (const [vat, expect] of [[11.98, 400], [12, 200]]) {
  const r = await make(`vat${String(vat).replace('.', '')}`, { ...wilson, vatAmount: vat });
  const sent = r.refused ? r.refused : (await act(U.ana, r, 'submit')).res;
  ok(`VAT ${vat.toFixed(2)} on 100.00 is ${expect === 200 ? 'accepted' : 'refused when sent'}`, expect === 200 ? sent.s === 200 : sent.s >= 400);
  if (!r.refused) { await call(U.ana, 'POST', `/receipts/${r.id}/withdraw`, { version: sent.d?.receipt?.version }); await call(U.ana, 'DELETE', `/receipts/${r.id}`); }
}
for (const discountAmount of [112.01, 112]) {
  const res = await call(U.ana, 'POST', '/receipts', { payee: `Too much ${tag}`, ...BIR('disc', { ...wilson, transactionType: 'product', withheld: false, whtRate: null, whtAmount: null, discountAmount }) });
  ok(`a discount of ${discountAmount} on 112.00 leaves nothing to pay and is refused`, res.s === 400 && /must be less than the gross amount/.test(JSON.stringify(res.d)));
}
// A receipt saved before that rule cannot be sent either (written straight into the database to stand for an old one).
const old = await make('Old', { ...wilson, transactionType: 'product', withheld: false, whtRate: null, whtAmount: null });
sql(`UPDATE receipt SET discountAmount = amount WHERE id = ${old.id}`);
const oldSent = (await act(U.ana, old, 'submit')).res;
ok('an older draft with nothing left to pay cannot be submitted', oldSent.s === 400 && oldSent.d.error.code === 'NOTHING_TO_PAY');
await call(U.ana, 'DELETE', `/receipts/${old.id}`);
// The same for the tax rule: a draft saved before it, answered No on a service, cannot be sent as it is.
const preRule = await make('Before the tax rule', { ...wilson, transactionType: 'product', withheld: false, whtRate: null, whtAmount: null });
sql(`UPDATE receipt SET transactionType = 'service' WHERE id = ${preRule.id}`);
const preSent = (await act(U.ana, preRule, 'submit')).res;
ok('an older draft answered No on a service cannot be submitted, and says why', preSent.s === 400 && preSent.d.error.code === 'WITHHOLDING_MISMATCH' && /must be Yes/.test(preSent.d.error.message));
await call(U.ana, 'DELETE', `/receipts/${preRule.id}`);

/* ---- receipts: tax withheld, tax and discount, nothing taken off; then one decided after the batch is closed ---- */
const a = await approve(await make('Wilson', wilson));
const b = await approve(await make('Discounted', { amount: 1120, vatableAmount: 1000, vatAmount: 120, transactionType: 'service', withheld: true, whtRate: 2, whtAmount: 20, discountAmount: 50 }));
const plain = await approve(await make('Plain', { ...wilson, transactionType: 'product', withheld: false, whtRate: null, whtAmount: null }));
const late = await submit(await make('AfterClose', wilson));
ok('the receipts were approved', [a, b, plain].every((r) => r?.status === 'approved') && late?.status === 'submitted');
ok('the receipt carries what is to be paid', a.toPay === 110 && a.amount === 112 && a.deducted.tax === 2 && b.toPay === 1050 && b.deducted.discount === 50 && plain.toPay === 112);

/* ---- the printed document ---- */
const docA = await documentOf(a);
ok('the document approves the net amount for reimbursement', /NET AMOUNT APPROVED FOR REIMBURSEMENT[\s\S]{0,40}PHP 110\.00/.test(docA.text));
ok('and shows the gross and what was taken off', /INVOICE GROSS AMOUNT\s+PHP 112\.00/.test(docA.text) && /Invoice gross PHP 112\.00 less tax withheld PHP 2\.00/.test(docA.text));
ok('and still fits on one page', docA.pages === 1);
const docB = await documentOf(b);
ok('with a discount too, both are named', /PHP 1,050\.00/.test(docB.text) && /less tax withheld PHP 20\.00 and discount PHP 50\.00/.test(docB.text) && docB.pages === 1);
ok('with nothing taken off the document is as before', /INVOICE GROSS AMOUNT APPROVED FOR REIMBURSEMENT[\s\S]{0,40}PHP 112\.00/.test((await documentOf(plain)).text));

/* ---- closing the batch: what Accounting is told ---- */
await closeBatch(U, 'ana');
const batchId = (await fresh(a)).batch.id;
const closedMail = email('batch_update', RICA, a.refNo);
ok('the batch-closed email lists the net amounts', closedMail.includes(`${a.refNo} · Wilson ${tag} · PHP 110.00`) && closedMail.includes(`${b.refNo} · Discounted ${tag} · PHP 1,050.00`));
ok('and totals them', /ready to pay \(PHP 1,272\.00\)/.test(closedMail));
const c = await decide(late);
const readyMail = email('ready_to_pay', RICA, c.refNo);
ok('the ready-to-pay email asks for the net amount and says why', readyMail.includes('PHP 110.00 (receipt PHP 112.00 less tax withheld PHP 2.00)'));

/* ---- totals ---- */
const queue = (await call(U.rica, 'GET', '/payments/queue')).d;
const mine = queue.groups.flatMap((g) => g.receipts);
ok('Ready to pay asks for the net amount', mine.find((r) => r.id === a.id)?.toPay === 110);
ok('its totals are the net amounts added up', queue.groups.every((g) => g.total === total(g.receipts.map((r) => r.toPay))) && queue.totals.total === total(mine.map((r) => r.toPay)));
ok('and so is the batch on that page', queue.batches.find((x) => x.id === batchId)?.total === total(mine.filter((r) => r.batch?.id === batchId).map((r) => r.toPay)));
const dash = (await call(U.rica, 'GET', '/dashboard')).d;
ok('the dashboard "waiting to be paid" agrees with Ready to pay', dash.payable.total === queue.totals.total && dash.payable.count === queue.totals.count);
const approved = [];
for (let page = 1; page < 40; page++) { const d = (await call(U.paolo, 'GET', `/receipts?status=approved&pageSize=100&page=${page}`)).d; approved.push(...d.items); if (d.items.length < 100) break; }
ok('the Approver’s "approved, not paid" is the net too', (await call(U.paolo, 'GET', '/dashboard')).d.approvedDue === total(approved.map((r) => r.toPay)));
const batch = (await call(U.rica, 'GET', `/batches/${batchId}`)).d.batch;
ok('the batch page says what would be paid now', batch.toPay === total(batch.payable.map((p) => p.toPay)) && batch.payable.find((p) => p.id === b.id)?.toPay === 1050 && batch.total > batch.toPay);

/* ---- the reminder email ---- */
const rica = (await call(U.admin, 'GET', '/email-schedules/choices')).d.people.find((u) => u.name === 'Rica Tan');
const sched = await call(U.admin, 'POST', '/email-schedules', { name: `Net ${tag}`, isOn: false, steps: ['pay'], minDays: 0, userIds: [rica.id], roleIds: [], intervalMinutes: 1440, startTime: '08:00', endTime: '18:00', days: [1], timeZone: 'Asia/Manila' });
const schedId = sched.d?.schedule?.id;
await call(U.admin, 'POST', `/email-schedules/${schedId}/send-now`);
const reminder = email('reminder', RICA, a.refNo);
ok('a reminder about waiting payments lists the net amount', reminder.includes(`${a.refNo} · Wilson ${tag} (₱110.00)`));
await call(U.admin, 'DELETE', `/email-schedules/${schedId}`);

/* ---- what can be paid ---- */
const A = await fresh(a, U.rica);
const over = await pay(U.rica, [A], { amounts: { [a.id]: 112 } });
ok('paying the gross when tax was withheld is refused', over.s === 400 && over.d.error.code === 'OVERPAID' && /amount to pay \(110\.00\)/.test(over.d.error.message));
const under = await pay(U.rica, [A], { amounts: { [a.id]: 109.99 } });
ok('paying less than the net still needs a reason', under.s === 400 && under.d.error.code === 'SHORT_REASON');

/* ---- in the browser: Ready to pay, and paying ---- */
const browser = await chromium.launch({ channel: 'chrome' });
const errors = [];
async function open(address, url, size = { width: 1280, height: 900 }) {
  const ctx = await browser.newContext({ viewport: size, baseURL: process.env.WEB ?? 'http://localhost:5173' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/');
  await page.fill('input[type=email]', address);
  await page.fill('input[type=password]', 'Reimsys#2026');
  await page.click('button[type=submit]');
  await page.waitForSelector('.shell');
  await page.goto(url);
  return page;
}
const noSideways = (p) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
for (const [size, width] of [['phone', 390], ['laptop', 1280]]) {
  const p = await open(RICA, '/pay', { width, height: 900 });
  const row = p.locator('a.row', { hasText: a.refNo });
  await row.waitFor();
  ok(`${size}: Ready to pay shows the net amount with the gross under it`, /₱110\.00[\s\S]*gross ₱112\.00/.test(await row.innerText()));
  await p.locator(`input[aria-label="Select ${a.refNo}"]`).check();
  ok(`${size}: the selection adds up the net amount`, (await p.locator('.savebar').innerText()).includes('₱110.00'));
  await p.click('.savebar button:has-text("Mark as paid")');
  const box = p.locator(`input[aria-label="Amount paid for ${a.refNo}"]`);
  await box.waitFor();
  const dialog = await p.locator('[role=dialog]').innerText();
  ok(`${size}: the payment form starts at the net amount and says why`, (await box.inputValue()) === '110' && /less tax withheld ₱2\.00 · to pay ₱110\.00/.test(dialog) && /Total ₱110\.00/.test(dialog));
  await box.fill('112');
  ok(`${size}: typing the gross is marked as too much`, /cannot be more than the amount to pay/.test(await p.locator('[role=dialog]').innerText()));
  await box.fill('110');
  ok(`${size}: no sideways scrolling`, await noSideways(p));
  await p.screenshot({ path: path.join(OUT, `pay-${size}.png`) });
  if (size === 'laptop') {
    await p.locator('input[aria-label="Proof of payment"]').setInputFiles({ name: 'proof.png', mimeType: 'image/png', buffer: Buffer.concat([PNG, Buffer.from('net' + Math.random())]) });
    await p.click('[role=dialog] button:has-text("Mark as paid")');
    await p.locator('text=Marked as paid').waitFor();
  }
}
const paidA = await fresh(a);
ok('the net amount is recorded as paid, with no reason needed', paidA.status === 'paid' && paidA.payment.amount === 110 && !paidA.payment.shortReason);
const paidMail = email('paid', ANA, a.refNo);
ok('the paid email says what was taken off', paidMail.includes(`${a.refNo} · Wilson ${tag} · PHP 110.00 (receipt PHP 112.00 less tax withheld PHP 2.00)`));
const detail = await open(ANA, `/receipts/${a.id}`);
const after = (p, term) => p.locator('dt', { hasText: new RegExp(`^${term}$`) }).locator('xpath=following-sibling::dd[1]');
await after(detail, 'Amount paid').waitFor();
ok('the paid receipt does not read as short-paid', (await after(detail, 'Amount paid').innerText()).trim() === '₱110.00');
ok('and shows how the net amount was worked out', /₱110\.00[\s\S]*Gross ₱112\.00 less tax withheld ₱2\.00 and discount ₱0\.00/.test(await after(detail, 'Net amount').last().innerText()));
await detail.screenshot({ path: path.join(OUT, 'paid-receipt.png'), fullPage: true });

/* ---- paying the batch, and paying short ---- */
const batchPage = await open(RICA, `/batches/${batchId}`);
await batchPage.locator('[data-testid=batch-to-pay]').waitFor();
const now = (await call(U.rica, 'GET', `/batches/${batchId}`)).d.batch;
ok('the batch page shows what is to be paid', (await batchPage.locator('[data-testid=batch-to-pay]').innerText()).replace(/,/g, '').includes(`₱${now.toPay.toFixed(2)} to pay`));
const form = new FormData();
form.append('method', 'Bank transfer');
form.append('paidOn', today());
form.append('lines', JSON.stringify(now.payable.filter((p) => p.id === b.id || p.id === plain.id).map((p) => ({ receiptId: p.id, version: p.version, amount: p.toPay, shortReason: null }))));
form.append('proof', new Blob([Buffer.concat([PNG, Buffer.from('batch' + Math.random())])], { type: 'image/png' }), 'proof.png');
const batchPaid = await fetch(`${B}/batches/${batchId}/pay`, { method: 'POST', headers: H(U.rica, false), body: form });
ok('paying from the batch takes the net amounts', batchPaid.status === 201 && (await batchPaid.json()).payments[0].total === 1162);
const short = await pay(U.rica, [await fresh(c, U.rica)], { amounts: { [c.id]: 100 }, reasons: { [c.id]: 'Advance of 10.00 deducted' } });
ok('paying less than the net with a reason works', short.s === 201);
const shortMail = email('paid', ANA, c.refNo);
ok('its email says what was due', shortMail.includes('PHP 100.00 (receipt PHP 112.00 less tax withheld PHP 2.00, so PHP 110.00 was due)'));
const cPage = await open(ANA, `/receipts/${c.id}`);
await after(cPage, 'Amount paid').waitFor();
ok('and the receipt shows it was short of the net', /₱100\.00\s*of ₱110\.00/.test(await after(cPage, 'Amount paid').innerText()));
ok('"paid" on the dashboard is the money that went out', cents((await call(U.paolo, 'GET', '/dashboard')).d.sums.paid) === cents(sql("SELECT SUM(paidAmount) FROM receipt WHERE status='paid'")));

/* ---- exports and the report ---- */
const payments = csv(await textOf(`/payments/export?format=csv&from=${today()}&to=${today()}`, U.rica));
const col = (rows, name) => rows[0].indexOf(name);
const rowB = rowOf(payments, b.refNo);
ok('the payments export gives the tax withheld, discount and net', Number(rowB?.[col(payments, 'Tax withheld (PHP)')]) === 20 && Number(rowB?.[col(payments, 'Discount (PHP)')]) === 50 && Number(rowB?.[col(payments, 'Net amount (PHP)')]) === 1050 && Number(rowB?.[col(payments, 'Amount paid (PHP)')]) === 1050);
const xlsx = await textOf(`/payments/export?format=xlsx&from=${today()}&to=${today()}`, U.rica);
ok('and the Excel version is made', xlsx.subarray(0, 2).toString() === 'PK');
const exported = csv(await textOf('/receipts/export?format=csv', U.admin));
ok('the receipts export has the net amount', Number(rowOf(exported, a.refNo)?.[col(exported, 'Net amount (PHP)')]) === 110 && Number(rowOf(exported, b.refNo)?.[col(exported, 'Net amount (PHP)')]) === 1050);

const range = { from: today().slice(0, 8) + '01', to: today(), payment: 'all' };
const reports = {};
for (const format of ['csv', 'xlsx', 'pdf']) {
  const id = (await call(U.ana, 'POST', '/reports', { ...range, format })).d.report.id;
  for (let i = 0; i < 60; i++) { const r = (await call(U.ana, 'GET', '/reports')).d.reports.find((x) => x.id === id); if (r.status !== 'pending') break; await wait(500); }
  reports[format] = id;
}
const rep = csv(await textOf(`/reports/${reports.csv}/file`, U.ana));
const netCol = col(rep, 'Net amount (PHP)'), discCol = col(rep, 'Discount'), grossCol = col(rep, 'Gross amount (PHP)');
const rows = rep.slice(1, -1), foot = rep.at(-1);
const sum = (k) => total(rows.map((r) => r[k]));
ok('each report row shows its net amount', Number(rowOf(rep, a.refNo)?.[netCol]) === 110 && Number(rowOf(rep, b.refNo)?.[netCol]) === 1050 && Number(rowOf(rep, b.refNo)?.[discCol]) === 50);
ok('the report totals add up its columns', Number(foot[netCol]) === sum(netCol) && Number(foot[grossCol]) === sum(grossCol) && Number(foot[discCol]) === sum(discCol));
const preview = (await call(U.ana, 'GET', `/reports/preview?from=${range.from}&to=${range.to}&payment=all`)).d;
ok('"not yet paid" in a report is the net still to go out', preview.unpaid === total(rows.filter((r) => r.includes('Not yet paid')).map((r) => r[netCol])));
ok('the spreadsheet and PDF reports are made', (await textOf(`/reports/${reports.xlsx}/file`, U.ana)).subarray(0, 2).toString() === 'PK' && /NET/.test(pdfText(await textOf(`/reports/${reports.pdf}/file`, U.ana))));
const shown = await open(ANA, `/reports/${reports.csv}`);
await shown.locator('th', { hasText: /^Net$/ }).waitFor();
ok('the report on screen has a Net total', (await shown.locator('.tile', { hasText: 'Net total' }).innerText()).replace(/,/g, '').includes(`₱${sum(netCol).toFixed(2)}`));

/* ---- reversing a payment makes the document again ---- */
const fileOf = () => sql(`SELECT filePath FROM reimbursementdocument WHERE receiptId = ${a.id}`);
const before = fileOf();
const reversed = await act(U.rica, await fresh(a, U.rica), 'reverse_payment', { note: 'Paid to the wrong account' });
for (let i = 0; i < 40 && fileOf() === before; i++) await wait(500);
ok('reversing puts it back to be paid at the net, with the document made again', reversed.r?.status === 'approved' && reversed.r.toPay === 110 && fileOf() !== before && /NET AMOUNT APPROVED[\s\S]{0,40}PHP 110\.00/.test((await documentOf(a)).text));

/* ---- the form ---- */
const draft = await make('Form', wilson);
const e = await open(ANA, `/receipts/${draft.id}/edit`);
await e.waitForSelector('.steps');
const step = async (name) => { await e.locator(`.steps button[aria-label$=": ${name}"]`).click(); await e.waitForSelector(`.steph:has-text("${name}")`); };
const netbox = e.locator('[data-testid=net-amount]');
await step('Tax withheld');
ok('the tax withheld step shows what will be reimbursed', /₱110\.00[\s\S]*This is what is reimbursed, so it should be what you paid the vendor/.test(await netbox.innerText()));
ok('and says to check the tax withheld amount if the full amount was paid', /If you paid the full ₱112\.00, check the tax withheld amount/.test(await netbox.innerText()));
await e.screenshot({ path: path.join(OUT, 'form-wht.png') });
await e.getByLabel(/Withholding tax amount/).fill('');
ok('no net amount is guessed while the withholding amount is empty', (await netbox.count()) === 0);
await e.getByLabel(/Withholding tax amount/).fill('2');
await step('Proof and review');
ok('the review lists the net amount', /Net amount\s*₱110\.00/.test(await e.locator('.review').innerText()));
await step('VAT details');
const vat = e.getByLabel(/^VAT amount/);
await vat.fill('11.98');
ok('11.98 is marked on the form as something to fix', (await e.locator('.note.bad').count()) > 0);
await vat.fill('11.99');
ok('11.99 gets a note to check the invoice, not a stop', (await e.locator('.note.bad').count()) === 0 && /12\.00, but 11\.99 was entered/.test(await e.locator('.note.warn').innerText()));
await vat.fill('12');
ok('12.00 has no note', (await e.locator('.note').count()) === 0);
await e.getByRole('radio', { name: /^No/ }).last().click();
await e.getByLabel(/^Discount/).fill('10');
ok('with "No", only the discount comes off, and nothing is said about the tax', (await netbox.innerText()).includes('₱102.00') && !/answer No/.test(await netbox.innerText()));
await e.getByLabel(/^Discount/).fill('112');
await e.click('.card button:has-text("Next")');
ok('a discount that leaves nothing stops at this step and says why', /must be less than the gross amount/.test(await e.locator('.card').innerText()) && /VAT details/.test(await e.locator('.steph').innerText()));
await call(U.ana, 'DELETE', `/receipts/${draft.id}`);

ok('no errors in the browser', errors.length === 0 || (console.log(errors.slice(0, 5)), false));
await browser.close();
done();
