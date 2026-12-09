// Checks the potential tax loss on the dashboard and the employee evaluation, against a running API: the figures follow the Tax withheld answer,
// a Med Ref sees only their own, management sees every employee, and the totals add up. Needs the API (4000). Usage: node e2e/tax-impact.mjs
import { spawnSync } from 'node:child_process';
import { call, loginAll, today, PNG, B, H } from './payment-helpers.mjs';
// A receipt answered No that is not a product only exists from before the rule (a Service or Rental is Yes), so it is made by changing the saved type.
const sql = (q) => { const r = spawnSync(process.env.MYSQL ?? 'C:/xampp/mysql/bin/mysql.exe', ['-uroot', 'reimsys', '-N', '-B', '-e', q], { encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };

const U = await loginAll();
let failed = 0;
const check = (n, c, x = '') => { console.log(c ? '  ok  ' : '  FAIL', n, c ? '' : x); if (!c) failed++; };
const stamp = Date.now();
const DAY = new Date(Date.UTC(2000, 0, 1) + (stamp % 7000) * 86_400_000).toISOString().slice(0, 10); // a day no other run uses, so the figures below are exact

const settings = (await call(U.admin, 'GET', '/app-settings')).d.settings;
check('the default withholding rate is a setting', typeof settings.defaultWhtRate === 'number' && settings.defaultWhtRate > 0, JSON.stringify(settings));
await call(U.admin, 'PUT', '/app-settings', { ...settings, defaultWhtRate: 2, askWithholding: true, requireVendorTin: true });

const base = { receiptDate: DAY, amount: 1120, birInvoice: true, invoiceUnderCompany: false, vendorAddress: 'Cebu', vendorTin: '123-456-789-00000', transactionType: 'product', vatType: 'vatable', vatableAmount: 1000, vatAmount: 120, reasonForSpending: 'Supplies', classification: 'meal_personal', vatExemptAmount: 0, discountAmount: 0, chargeLocationId: 1 };
async function upload(url, headers, make) { for (let i = 0; i < 8; i++) { const r = await fetch(url, { method: 'POST', headers, body: make() }); if (r.status !== 429) return r; await new Promise((x) => setTimeout(x, 10_000)); } } // the upload limit is 60 a minute, which the tests before this one can use up
async function submitted(c, extra) {
  const r = (await call(c, 'POST', '/receipts', { ...base, ...extra })).d?.receipt;
  if (!r) throw new Error('could not create ' + JSON.stringify(extra));
  await upload(`${B}/receipts/${r.id}/evidence`, H(c, false), () => { const f = new FormData(); f.append('files', new Blob([Buffer.concat([PNG, Buffer.from(String(stamp) + extra.invoiceNo)])], { type: 'image/png' }), 'p.png'); return f; });
  const cur = (await call(c, 'GET', `/receipts/${r.id}`)).d.receipt;
  // The day is long before any batch, so it goes in the way an older receipt does: asked for, then accepted by an admin.
  await call(c, 'POST', '/batches', {}); // already open is fine
  const asked = await call(c, 'POST', `/receipts/${cur.id}/late-request`, { reason: 'Old receipt for the tax figures' });
  if (asked.s !== 201) throw new Error('request failed ' + JSON.stringify(asked.d));
  const s = await call(U.admin, 'POST', `/receipts/${cur.id}/late-request/accept`, {});
  if (s.s !== 200) throw new Error('accept failed ' + JSON.stringify(s.d));
  return s.d.receipt;
}

console.log('The receipt shows what the answer costs');
const no = await submitted(U.ana, { payee: 'Tax No ' + stamp, invoiceNo: 'TN-' + stamp, withheld: false });
sql(`UPDATE receipt SET transactionType = 'service' WHERE id = ${no.id}`); // stands for a receipt saved before the rule
const prod = await submitted(U.ana, { payee: 'Tax Product ' + stamp, invoiceNo: 'TP-' + stamp, withheld: false });
const yes = await submitted(U.ana, { payee: 'Tax Yes ' + stamp, invoiceNo: 'TY-' + stamp, transactionType: 'service', withheld: true, whtRate: 1, whtAmount: 10 });
const dNo = (await call(U.ana, 'GET', `/receipts/${no.id}`)).d.receipt;
const dYes = (await call(U.ana, 'GET', `/receipts/${yes.id}`)).d.receipt;
const dProd = (await call(U.ana, 'GET', `/receipts/${prod.id}`)).d.receipt;
check('a product answered No: no potential loss and not incomplete (No is the required answer)', dProd.impact.potentialLoss === 0 && dProd.incompleteReasons.length === 0, JSON.stringify([dProd.impact, dProd.incompleteReasons]));
check('No: tax on the gross (22.40) instead of the net (20.00): a potential loss of 2.40', dNo.impact.ifNo === 22.4 && dNo.impact.ifYes === 20 && dNo.impact.potentialLoss === 2.4 && !('potentialSavings' in dNo.impact), JSON.stringify(dNo.impact));
check('Yes: the typed rate is used on the net amount, and nothing is lost or saved', dYes.impact.rate === 1 && dYes.impact.rateSource === 'entered' && dYes.impact.ifYes === 10 && dYes.impact.ifNo === 11.2 && !('potentialSavings' in dYes.impact) && dYes.impact.potentialLoss === 0, JSON.stringify(dYes.impact));
check('an answer of No counts as an incomplete receipt', dNo.incompleteReasons.includes('Tax withheld answered No') && dYes.incompleteReasons.length === 0, JSON.stringify([dNo.incompleteReasons, dYes.incompleteReasons]));

console.log('\nThe Med Ref sees only their own');
const q = `?from=${DAY}&to=${DAY}`;
const own = (await call(U.ana, 'GET', '/dashboard/tax-impact' + q)).d;
check('scope is "own" and there is no employee list', own.scope === 'own' && own.employees.length === 0, JSON.stringify(own.scope));
check('the totals are exactly this Med Ref\'s receipts', own.totals.receipts === 3 && own.totals.potentialLoss === 2.4 && !('potentialSavings' in own.totals) && own.totals.taxWithheld === 10 && own.totals.answeredNo === 1 && own.totals.answeredYes === 1 && own.totals.incomplete === 1, JSON.stringify(own.totals));
const other = (await call(U.mark, 'GET', '/dashboard/tax-impact' + q)).d;
check('another Med Ref sees none of them', other.totals.receipts === 0 && other.totals.potentialLoss === 0 && other.employees.length === 0, JSON.stringify(other.totals));

console.log('\nManagement sees every employee');
const all = (await call(U.admin, 'GET', '/dashboard/tax-impact' + q)).d;
check('scope is "all"', all.scope === 'all');
check('the company totals match', all.totals.receipts === 3 && all.totals.potentialLoss === 2.4 && !('potentialSavings' in all.totals), JSON.stringify(all.totals));
const listOf = (who, id, more = '') => call(who, 'GET', `/dashboard/tax-impact/receipts?employeeId=${id}${more}`);
const ana = all.employees.find((e) => e.incomplete === 1);
const anas = ana ? (await listOf(U.admin, ana.employeeId, q.replace('?', '&'))).d : null;
check('the employee evaluation names the person, with the loss and the submission', !!ana && ana.potentialLoss === 2.4 && ana.answeredNo === 1 && anas.total === 1 && anas.items.length === 1 && anas.items[0].refNo === no.refNo, JSON.stringify([all.employees, anas]));
check('the report itself does not carry anyone\'s receipts', all.employees.every((e) => !('submissions' in e)));
check('a Med Ref cannot ask for a person\'s receipts', (await listOf(U.ana, ana?.employeeId)).s === 403);
check('a missing person or an impossible month is refused', (await listOf(U.admin, 'abc')).s === 400 && (await listOf(U.admin, ana?.employeeId, '&month=2026-13')).s === 400);
check('the employee rows add up to the company totals', Math.abs(all.employees.reduce((t, e) => t + e.potentialLoss, 0) - all.totals.potentialLoss) < 0.005);
check('the largest-loss list has the receipt, with the reason', all.worst[0]?.id === no.id && all.worst[0].reasons.includes('Tax withheld answered No'), JSON.stringify(all.worst));
check('the monthly figures add up to the totals', Math.abs(all.months.reduce((t, m) => t + m.potentialLoss, 0) - all.totals.potentialLoss) < 0.005 && all.months.every((m) => /^\d{4}-\d{2}$/.test(m.month)));
const onlyAna = (await call(U.admin, 'GET', '/dashboard/tax-impact' + q + `&employeeId=${999999}`)).d;
check('filtering by an employee with no receipts gives zero', onlyAna.totals.receipts === 0);

console.log('\nThe default rate follows the setting');
await call(U.admin, 'PUT', '/app-settings', { ...settings, defaultWhtRate: 5, askWithholding: true });
const dNo5 = (await call(U.ana, 'GET', `/receipts/${no.id}`)).d.receipt;
check('at 5% the potential loss of the No receipt is 6.00 (5% of the 120 VAT)', dNo5.impact.potentialLoss === 6, JSON.stringify(dNo5.impact));
check('the dashboard follows', (await call(U.ana, 'GET', '/dashboard/tax-impact' + q)).d.totals.potentialLoss === 6);
check('a rate over 100 is refused', (await call(U.admin, 'PUT', '/app-settings', { ...settings, defaultWhtRate: 150 })).s === 400);
await call(U.admin, 'PUT', '/app-settings', settings);

console.log('\nAdministrator: the whole, and one person at a time');
{
  const whole = (await call(U.admin, 'GET', '/dashboard/tax-impact')).d;
  const first = whole.people[0];
  check('the list of people comes with the figures', whole.scope === 'all' && whole.people.length >= 1 && whole.people.every((x) => x.id && x.name), JSON.stringify(whole.people));
  const one = (await call(U.admin, 'GET', '/dashboard/tax-impact?employeeId=' + first.id)).d;
  check('one person: only their receipts', one.employeeId === first.id && one.employees.every((e) => e.employeeId === first.id) && one.worst.every((w) => w.employeeId === first.id), JSON.stringify(one.totals));
  check('and the list of people does not shrink when one is chosen', one.people.length === whole.people.length);
  const sum = whole.people.length === 1 ? whole.totals.potentialLoss : null;
  let total = 0;
  for (const x of whole.people) total += (await call(U.admin, 'GET', '/dashboard/tax-impact?employeeId=' + x.id)).d.totals.potentialLoss;
  check('the people add up to the whole', Math.abs(total - whole.totals.potentialLoss) < 0.011, total + ' vs ' + whole.totals.potentialLoss);
  const peek = (await call(U.ana, 'GET', '/dashboard/tax-impact?employeeId=' + (first.id + 1000))).d;
  check('a Med Ref who asks for someone else still gets only their own, and no list of people', peek.scope === 'own' && peek.people.length === 0 && peek.employeeId === null, JSON.stringify(peek.totals));
}

console.log('\nMonth by month');
const mm = (await call(U.liza, 'GET', '/dashboard/tax-impact')).d;
const em = mm.employeeMonths;
check('management gets every listed employee month by month, newest month first', em.employees.length === mm.employees.length && em.months.length >= 1 && [...em.months].sort().reverse().join() === em.months.join(), JSON.stringify(em.months));
const cellLoss = em.employees.reduce((n, e) => n + Object.values(e.cells).reduce((x, c) => x + c.potentialLoss, 0), 0);
// Each month of the person with the most problem receipts: the list is that month's, counted in full and never longer than 50.
const busiest = [...mm.employees].sort((a, b) => b.incomplete - a.incomplete)[0];
let listed = 0;
const wrong = [];
for (const [month, cell] of Object.entries(em.employees.find((x) => x.employeeId === busiest.employeeId).cells)) {
  const got = (await call(U.liza, 'GET', `/dashboard/tax-impact/receipts?employeeId=${busiest.employeeId}&month=${month}`)).d;
  listed += got.total;
  if (got.total !== cell.incomplete || got.items.length !== Math.min(50, cell.incomplete) || !got.items.every((s) => s.date.startsWith(month))) wrong.push(month);
}
check('every month lists its own receipts, counted in full, at most 50 at a time', wrong.length === 0 && listed === busiest.incomplete, JSON.stringify({ wrong, listed, of: busiest.incomplete }));
const wholeList = (await call(U.liza, 'GET', `/dashboard/tax-impact/receipts?employeeId=${busiest.employeeId}`)).d;
check('the whole period counts them all and lists the newest 50', wholeList.total === busiest.incomplete && wholeList.items.length === Math.min(50, busiest.incomplete));
check('the months add up to the whole-period loss', Math.abs(cellLoss - mm.employees.reduce((n, e) => n + e.potentialLoss, 0)) < 0.01, cellLoss + '');
check('a Med Ref gets no month-by-month table of people', (await call(U.ana, 'GET', '/dashboard/tax-impact')).d.employeeMonths.employees.length === 0);
check('the "only people who need attention" filter narrows the months too', (await call(U.liza, 'GET', '/dashboard/tax-impact?flagged=1')).d.employeeMonths.employees.length <= em.employees.length);

console.log('\nNot signed in');
check('the figures need a sign-in', (await fetch(B + '/dashboard/tax-impact', { headers: { 'x-requested-with': 'reimsys' } })).status === 401);
console.log(failed ? `\n${failed} FAILED` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
