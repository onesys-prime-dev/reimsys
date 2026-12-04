// Checks the answers added from the client's Google Form against a running API: VAT-exempt amount and discount, where to charge (an editable list),
// and the new classification list. Needs the API (4000). Usage: node e2e/form-fields.mjs
import { call, loginAll, today, PNG, B, H } from './payment-helpers.mjs';
// Today where the tester is: an older receipt would need an admin before it could be submitted.
const DAY = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);

const U = await loginAll();
let failed = 0;
const check = (n, c, x = '') => { console.log(c ? '  ok  ' : '  FAIL', n, c ? '' : x); if (!c) failed++; };
const stamp = Date.now();
const codes = (r) => (r.d?.error?.issues ?? []).map((i) => i.path[0]);

console.log('Where to charge');
const list = (await call(U.ana, 'GET', '/charge-locations')).d.locations;
const names = list.map((l) => l.name);
check('everyone signed in gets the four places from the form', ['Makati Medical Center', 'Solara Pharma Corp.', 'St. Lukes Medical Center - Quezon City', 'St. Lukes Medical Center - Taguig'].every((n) => names.includes(n)), JSON.stringify(names));
check('a Med Ref cannot change the list', (await call(U.ana, 'POST', '/charge-locations', { hospital: 'Nope ' + stamp })).s === 403 && (await call(U.ana, 'GET', '/charge-locations?all=true')).d.locations.every((l) => l.isActive));
const added = await call(U.admin, 'POST', '/charge-locations', { hospital: 'Test Clinic ' + stamp });
check('an administrator can add a place', added.s === 201 && added.d.location.isActive);
check('a duplicate name is refused', (await call(U.admin, 'POST', '/charge-locations', { hospital: 'Test Clinic ' + stamp })).s === 409);
check('a one-letter name is refused', (await call(U.admin, 'POST', '/charge-locations', { hospital: 'A' })).s === 400);
const id = added.d.location.id;
check('and rename it', (await call(U.admin, 'PATCH', `/charge-locations/${id}`, { hospital: 'Test Clinic B ' + stamp })).d.location.name === 'Test Clinic B ' + stamp);
check('it shows in the form list', (await call(U.ana, 'GET', '/charge-locations')).d.locations.some((l) => l.id === id));
await call(U.admin, 'PATCH', `/charge-locations/${id}`, { isActive: false });
check('switched off, it is hidden from the form list but the administrator still sees it', !(await call(U.ana, 'GET', '/charge-locations')).d.locations.some((l) => l.id === id) && (await call(U.admin, 'GET', '/charge-locations?all=true')).d.locations.some((l) => l.id === id && !l.isActive));
check('without a sign-in the list is refused', (await fetch(B + '/charge-locations', { headers: { 'x-requested-with': 'reimsys' } })).status === 401);

console.log('\nThe VAT-exempt amount counts in the total, the discount does not');
const base = { receiptDate: DAY, payee: 'Fields Test ' + stamp, amount: 1620, birInvoice: true, invoiceUnderCompany: false, vendorAddress: 'Cebu', vendorTin: '123-456-789-00000', transactionType: 'product', vatType: 'vatable', vatableAmount: 1000, vatAmount: 120, vatExemptAmount: 500, discountAmount: 50, withheld: false, reasonForSpending: 'Supplies', classification: 'meal_personal', chargeLocationId: list[0].id };
async function upload(url, headers, make) { for (let i = 0; i < 8; i++) { const r = await fetch(url, { method: 'POST', headers, body: make() }); if (r.status !== 429) return r; await new Promise((x) => setTimeout(x, 10_000)); } } // the upload limit is 60 a minute, which the tests before this one can use up
async function submit(extra, tag) {
  const r = (await call(U.ana, 'POST', '/receipts', { ...base, invoiceNo: tag + stamp, ...extra }));
  if (r.s !== 201) return { create: r };
  await upload(`${B}/receipts/${r.d.receipt.id}/evidence`, H(U.ana, false), () => { const f = new FormData(); f.append('files', new Blob([Buffer.concat([PNG, Buffer.from(tag + stamp)])], { type: 'image/png' }), 'p.png'); return f; });
  const cur = (await call(U.ana, 'GET', `/receipts/${r.d.receipt.id}`)).d.receipt;
  return { create: r, sub: await call(U.ana, 'POST', `/receipts/${cur.id}/submit`, { version: cur.version }), id: cur.id };
}
const good = await submit({}, 'G');
check('1,000 + 120 + 500 = 1,620 is accepted and submitted, whatever the discount', good.sub?.s === 200 && good.sub.d.receipt.status === 'submitted', JSON.stringify(good.sub?.d?.error));
const saved = (await call(U.ana, 'GET', `/receipts/${good.id}`)).d.receipt;
check('the receipt keeps the exempt amount, discount and place', saved.form.vatExemptAmount === 500 && saved.form.discountAmount === 50 && saved.form.chargeLocation?.id === list[0].id);
const noEx = await submit({ vatExemptAmount: 0 }, 'N');
check('without the exempt amount the total no longer matches and submitting is refused', noEx.sub?.d?.error?.code === 'TOTAL_MISMATCH', JSON.stringify(noEx.sub?.d?.error));
const impact = saved.impact;
check('the net for the tax is the vatable plus the exempt amount (1,500)', impact.net === 1500 && impact.gross === 1620 && impact.difference === 2.4, JSON.stringify(impact));
check('a negative discount is refused', codes(await call(U.ana, 'POST', '/receipts', { ...base, invoiceNo: 'D' + stamp, discountAmount: -1 })).includes('discountAmount'));

console.log('\nThe last page must be complete before submitting');
for (const [label, extra, code] of [
  ['no place to charge', { chargeLocationId: null }, 'FORM_INCOMPLETE'],
  ['no VAT-exempt amount', { vatExemptAmount: null, amount: 1120 }, 'FORM_INCOMPLETE'],
]) {
  const r = await submit(extra, 'L' + label.length);
  check(`${label}: it can be saved as a draft but not submitted`, r.create.s === 201 && r.sub?.d?.error?.code === code, JSON.stringify(r.sub?.d?.error ?? r.create.d?.error));
}

console.log('\nThe classification list');
for (const c of ['notarial', 'representation_recreation']) check(`"${c}" is accepted`, (await call(U.ana, 'POST', '/receipts', { ...base, invoiceNo: 'C' + c + stamp, classification: c })).s === 201);
for (const c of ['meal', 'representation']) check(`the old "${c}" is no longer on the list`, codes(await call(U.ana, 'POST', '/receipts', { ...base, invoiceNo: 'C' + c + stamp, classification: c })).includes('classification'));

console.log('\nWhere to charge is checked');
const badLoc = await call(U.ana, 'POST', '/receipts', { ...base, invoiceNo: 'L1' + stamp, chargeLocationId: 99999 });
check('a place that is not in the list is refused, not a server error', badLoc.s === 400 && badLoc.d?.error?.code === 'BAD_CHARGE_LOCATION', JSON.stringify(badLoc.d));
const loc = (await call(U.admin, 'POST', '/charge-locations', { hospital: 'Switched off ' + stamp })).d.location;
await call(U.admin, 'PATCH', '/charge-locations/' + loc.id, { isActive: false });
check('a place that is switched off cannot be chosen', (await call(U.ana, 'POST', '/receipts', { ...base, invoiceNo: 'L2' + stamp, chargeLocationId: loc.id })).s === 400);
check('and a Med Ref cannot change the list', (await call(U.ana, 'POST', '/charge-locations', { hospital: 'Nope ' + stamp })).s === 403);

console.log('\nLocation, hospital, doctor');
const addPlace = (body) => call(U.admin, 'POST', '/charge-locations', body);
const send = (tag, chargeLocationId) => call(U.ana, 'POST', '/receipts', { ...base, invoiceNo: tag + stamp, chargeLocationId });
const town = 'Town ' + stamp;
const alone = (await addPlace({ location: town, hospital: '  General   Hospital ' })).d.location;
check('a place has a location and a hospital, with doubled spaces removed', alone?.hospital === 'General Hospital' && alone.name === `${town} / General Hospital` && alone.doctor === '', JSON.stringify(alone));
const early = await send('D0', alone.id);
check('with no doctor listed the hospital can be chosen on its own', early.s === 201, JSON.stringify(early.d?.error));
const doc = (await addPlace({ location: town, hospital: 'General Hospital', doctor: 'Dr. Santos' })).d.location;
check('a doctor is listed under it', doc?.name === `${town} / General Hospital / Dr. Santos`, JSON.stringify(doc));
check('the same entry twice is refused, whatever the capitals', (await addPlace({ location: town.toUpperCase(), hospital: 'general hospital', doctor: 'dr. santos' })).s === 409);
check('an entry without a hospital is refused', (await addPlace({ location: town, doctor: 'Dr. Nobody' })).s === 400);
const bare = await send('D1', alone.id);
check('now the hospital alone is refused', bare.s === 400 && bare.d?.error?.code === 'CHOOSE_DOCTOR', JSON.stringify(bare.d?.error));
check('and the doctor is accepted', (await send('D2', doc.id)).s === 201);
const kept = await call(U.ana, 'PATCH', `/receipts/${early.d.receipt.id}`, { ...base, invoiceNo: 'D0' + stamp, chargeLocationId: alone.id });
check('a draft saved before keeps its place when saved again', kept.s === 200, JSON.stringify(kept.d?.error));
const proof = new FormData();
proof.append('files', new Blob([PNG], { type: 'image/png' }), 'proof.png');
await fetch(`${B}/receipts/${early.d.receipt.id}/evidence`, { method: 'POST', headers: H(U.ana, false), body: proof });
const sent = await call(U.ana, 'POST', `/receipts/${early.d.receipt.id}/submit`, { version: (await call(U.ana, 'GET', `/receipts/${early.d.receipt.id}`)).d.receipt.version });
check('but it cannot be submitted without the doctor', sent.s === 400 && /doctor/i.test(sent.d?.error?.message ?? ''), JSON.stringify(sent.d?.error));
const moved = (await call(U.admin, 'PATCH', `/charge-locations/${doc.id}`, { doctor: 'Dr. Reyes' })).d.location;
check('renaming the doctor keeps the location and hospital', moved?.name === `${town} / General Hospital / Dr. Reyes`, JSON.stringify(moved));
await call(U.admin, 'PATCH', `/charge-locations/${doc.id}`, { isActive: false });
check('with the doctor switched off the hospital can be chosen again', (await send('D3', alone.id)).s === 201);
await call(U.admin, 'PATCH', `/charge-locations/${alone.id}`, { isActive: false });

console.log('\nRenaming and moving with everything under it');
const from = 'Old Town ' + stamp, to = 'New Town ' + stamp;
const hosp = (await addPlace({ location: from, hospital: 'Group Hospital' })).d.location;
await addPlace({ location: from, hospital: 'Group Hospital', doctor: 'Dr. Cruz' });
await addPlace({ location: from, hospital: 'Group Clinic' });
const group = (body, as = U.admin) => call(as, 'PATCH', '/charge-locations/group', body);
const under = async (where) => (await call(U.admin, 'GET', '/charge-locations?all=true')).d.locations.filter((l) => l.location === where);
const listed = (rows) => rows.map((l) => l.name).sort().join(' | ');
check('a Med Ref cannot move anything', (await group({ location: from, toLocation: to }, U.ana)).s === 403);
const one = await group({ location: from, hospital: 'Group Hospital', toLocation: to });
check('moving a hospital takes its doctors along and leaves the others', one.s === 200 && one.d.changed === 2 && listed(await under(to)) === `${to} / Group Hospital | ${to} / Group Hospital / Dr. Cruz` && listed(await under(from)) === `${from} / Group Clinic`, JSON.stringify(one.d));
check('and renaming it renames it for them too', (await group({ location: to, hospital: 'Group Hospital', toHospital: 'Group Medical' })).s === 200 && (await under(to)).every((l) => l.hospital === 'Group Medical'));
await addPlace({ location: from, hospital: 'Group Medical', doctor: 'Dr. Cruz' });
const clash = await group({ location: from, toLocation: to });
check('a move that would list the same thing twice changes nothing at all', clash.s === 409 && (await under(from)).length === 2 && (await under(to)).length === 2, JSON.stringify(clash.d));
const offAll = await group({ location: to, hospital: 'Group Medical', isActive: false });
check('a hospital is switched off with its doctors', offAll.s === 200 && (await under(to)).every((l) => !l.isActive));
check('a group that is not there is "not found"', (await group({ location: 'Nowhere ' + stamp, toLocation: to })).s === 404);
check('and the id of one entry still works as before', (await call(U.admin, 'PATCH', `/charge-locations/${hosp.id}`, { isActive: true })).s === 200);
for (const l of [...await under(from), ...await under(to)]) await call(U.admin, 'PATCH', `/charge-locations/${l.id}`, { isActive: false });

console.log('\nThe dashboard figures only show other people to management');
const acc = (await call(U.rica, 'GET', '/dashboard/tax-impact')).d;
check('Accounting sees no other employee: no employee table and no receipts of others', acc?.scope === 'own' && acc.employees.length === 0 && acc.worst.length === 0 && acc.totals.receipts === 0, JSON.stringify(acc?.totals));

console.log('\nThe export has the new columns');
const csv = await (await fetch(B + '/receipts/export?format=csv&q=Fields%20Test', { headers: H(U.admin, false) })).text();
check('VAT-exempt amount, discount and where to charge', ['VAT-exempt amount', 'Discount', 'Where to charge', 'Makati Medical Center'].every((c) => csv.includes(c)));

console.log(failed ? `\n${failed} FAILED` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
