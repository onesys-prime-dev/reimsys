// Checks each Med Ref's own batch through the API, as each role: opening and closing it, the date rule and the request to an admin,
// checking and approving while it is open, paying only after it is closed, withdraw and return, reopening, and two presses at once.
// Needs the API (4000) running and the seed applied. It closes the demo Med Refs' batches and deletes their blocking drafts, so
// use it on a test database only. Usage: node e2e/batch-flow.mjs
import { B, F, H, PNG, call, checker, closeBatch, daysAgo, login, loginAll, makeDraft, makeInReview, pay, tag, today } from './payment-helpers.mjs';

const { ok, done } = checker();
const U = await loginAll();
U.manager = await login('manager@example.com');
console.log(`Run tag: ${tag}`);

const view = (c, r) => fetch(`${B}/receipts/${r.id}/evidence/${r.evidence[0].id}/file?mode=view`, { headers: H(c, false) });
const get = async (c, r) => (await call(c, 'GET', `/receipts/${r.id}`)).d?.receipt;
const mine = async (c) => (await call(c, 'GET', '/batches/mine')).d.open;
const batch = async (c, id) => (await call(c, 'GET', `/batches/${id}`)).d?.batch;
const err = (res) => res.d?.error?.code;
const send = async (c, r) => call(c, 'POST', `/receipts/${r.id}/submit`, { version: (await get(c, r)).version });
const act = async (c, r, action, note, extra = {}) => call(c, 'POST', `/receipts/${r.id}/${action}`, { version: (await get(c, r)).version, ...(note ? { note } : {}), ...extra });
const notes = async (c) => (await call(c, 'GET', '/notifications')).d.items;
const lastNote = async (c) => Math.max(0, ...(await notes(c)).map((n) => n.id));
const since = async (c, id) => (await notes(c)).filter((n) => n.id > id);
async function draft(owner, name, amount, receiptDate = today()) {
  const c = U[owner];
  const r = (await call(c, 'POST', '/receipts', { payee: `${name} ${tag}`, receiptDate, amount, ...F })).d.receipt;
  const f = new FormData();
  f.append('files', new Blob([Buffer.concat([PNG, Buffer.from(name + tag + Math.random())])], { type: 'image/png' }), 'receipt.png');
  return (await (await fetch(`${B}/receipts/${r.id}/evidence`, { method: 'POST', headers: H(c, false), body: f })).json()).receipt;
}
const edit = async (c, r, changes) => call(c, 'PATCH', `/receipts/${r.id}`, { payee: r.payee, receiptDate: r.receiptDate, amount: r.amount, ...F, ...changes });
async function payBatch(c, id, lines) {
  const f = new FormData();
  f.append('method', 'Bank transfer');
  f.append('paidOn', today());
  f.append('lines', JSON.stringify(lines.map((l) => ({ receiptId: l.id, version: l.version, amount: l.amount, shortReason: null }))));
  f.append('proof', new Blob([Buffer.concat([PNG, Buffer.from('batch proof' + Math.random())])], { type: 'image/png' }), 'proof.png');
  const res = await fetch(`${B}/batches/${id}/pay`, { method: 'POST', headers: H(c, false), body: f });
  return { s: res.status, d: await res.json().catch(() => null) };
}

await closeBatch(U, 'ana');
await closeBatch(U, 'mark');

console.log('\nOpening a batch');
ok('with none open, the Med Ref is told so, with today’s date', (await mine(U.ana)) === null && (await call(U.ana, 'GET', '/batches/mine')).d.today === today());
const d0 = await draft('ana', 'Just a draft', 5);
ok('saving a draft opens nothing', (await mine(U.ana)) === null);
await call(U.ana, 'DELETE', `/receipts/${d0.id}`);
for (const who of ['liza', 'paolo', 'rica', 'admin']) ok(`${who} cannot open a batch`, (await call(U[who], 'POST', '/batches', {})).s === 403);
const first = await draft('ana', 'First of batch', 400);
const sent = await send(U.ana, first);
ok('submitting with no open batch opens one and puts the receipt in it', sent.s === 200 && /^B-\d{4}-\d{6}$/.test(sent.d.receipt.batch?.code ?? '') && sent.d.receipt.batch.openedOn === today());
const A1 = sent.d.receipt.batch;
ok('it is her open batch', (await mine(U.ana))?.id === A1.id && (await mine(U.ana)).count === 1 && (await mine(U.ana)).total === 400);
ok('opening a second one is refused', err(await call(U.ana, 'POST', '/batches', {})) === 'ALREADY_OPEN');
const hist = (await call(U.ana, 'GET', `/receipts/${first.id}/history`)).d.items;
ok('the history records the batch', hist.some((h) => h.action === 'batch.receipt_added' && h.summary.includes(A1.code)));

console.log('\nTwo presses at once');
const both = await Promise.all([call(U.mark, 'POST', '/batches', {}), call(U.mark, 'POST', '/batches', {})]);
ok('two Open presses make one batch', both.map((x) => x.s).sort().join() === '201,409', both.map((x) => x.s).join());
const M0 = await mine(U.mark);
ok('an empty batch cannot be closed', err(await call(U.mark, 'POST', `/batches/${M0.id}/close`, {})) === 'BATCH_EMPTY');
ok('and stays open', (await mine(U.mark))?.id === M0.id);
await closeBatch(U, 'mark');
const t1 = await draft('mark', 'Twin one', 11);
const t2 = await draft('mark', 'Twin two', 12);
const twins = await Promise.all([send(U.mark, t1), send(U.mark, t2)]);
ok('two first submits at once both succeed, in one batch', twins.every((x) => x.s === 200) && twins[0].d.receipt.batch.id === twins[1].d.receipt.batch.id, JSON.stringify(twins.map((x) => [x.s, x.d?.receipt?.batch?.code, x.d?.error])));

console.log('\nWho sees which batch');
ok('a Med Ref sees only their own batches', (await call(U.ana, 'GET', '/batches?state=all')).d.batches.every((b) => b.owner?.name && b.owner.name === (sent.d.receipt.encoder.name)));
ok('and cannot open another Med Ref’s', (await call(U.mark, 'GET', `/batches/${A1.id}`)).s === 404);
for (const who of ['liza', 'paolo', 'rica', 'admin', 'manager']) ok(`${who} sees it`, (await call(U[who], 'GET', `/batches/${A1.id}`)).s === 200);
const look = await call(U.liza, 'GET', `/batches/lookup?code=${A1.code.toLowerCase()}`);
ok('typing the code finds it', look.s === 200 && look.d.id === A1.id);
ok('another Med Ref does not find it by code', (await call(U.mark, 'GET', `/batches/lookup?code=${A1.code}`)).s === 404);

console.log('\nThe date rule');
const old = await draft('ana', 'Old receipt', 90, daysAgo(3));
ok('an older receipt can be saved as a draft, which says it is too old', old.place?.blocked === true && old.place.openedOn === today() && old.place.code === A1.code);
const blocked = await send(U.ana, old);
ok('submitting it is refused, naming the batch', err(blocked) === 'BATCH_DATE' && blocked.d.error.message.includes(A1.code), JSON.stringify(blocked.d));
ok('it is still a draft with no batch', (await get(U.ana, old)).status === 'draft' && !(await get(U.ana, old)).batch);
ok('a draft the admin has not been asked about stays private', (await call(U.manager, 'GET', `/receipts/${old.id}`)).s === 404);

console.log('\nAsking an admin');
ok('a reason is required', (await call(U.ana, 'POST', `/receipts/${old.id}/late-request`, {})).s === 400);
ok('someone else cannot ask for her', [403, 404].includes((await call(U.mark, 'POST', `/receipts/${old.id}/late-request`, { reason: 'Not mine at all' })).s));
const fine = await draft('ana', 'Today receipt', 30);
ok('a receipt that is not too old needs no request', err(await call(U.ana, 'POST', `/receipts/${fine.id}/late-request`, { reason: 'No need really' })) === 'NOT_NEEDED');
await call(U.ana, 'DELETE', `/receipts/${fine.id}`);
const adminBefore = await lastNote(U.manager);
const asked = await call(U.ana, 'POST', `/receipts/${old.id}/late-request`, { reason: 'Bought on a field trip, receipt found late' });
ok('the request is made, and the receipt stays a draft', asked.s === 201 && asked.d.receipt.status === 'draft' && asked.d.receipt.lateRequest?.status === 'pending', JSON.stringify(asked.d));
ok('asking twice is refused', err(await call(U.ana, 'POST', `/receipts/${old.id}/late-request`, { reason: 'Asking again now' })) === 'ALREADY_ASKED');
ok('the Admin gets a notice', (await since(U.manager, adminBefore)).some((n) => n.receiptId === old.id));
const list = await call(U.manager, 'GET', '/batches/requests');
ok('the request is on the admin’s list', list.s === 200 && list.d.requests.some((q) => q.receipt.id === old.id && q.batch.code === A1.code && /field trip/.test(q.reason)));
for (const who of ['ana', 'liza', 'paolo', 'rica']) ok(`${who} cannot see the list`, (await call(U[who], 'GET', '/batches/requests')).s === 403);
const seen = await call(U.manager, 'GET', `/receipts/${old.id}`);
ok('the Admin can open that draft, and answer', seen.s === 200 && seen.d.receipt.canAnswerRequest === true && seen.d.receipt.actions.length === 0 && !seen.d.receipt.canEdit);
ok('and its proof', (await view(U.manager, seen.d.receipt)).status === 200);
ok('a Checker still cannot open it', (await call(U.liza, 'GET', `/receipts/${old.id}`)).s === 404);
for (const who of ['ana', 'liza', 'rica']) ok(`${who} cannot accept it`, [403, 404].includes((await call(U[who], 'POST', `/receipts/${old.id}/late-request/accept`, {})).s));
ok('the Admin cannot change or delete the draft', [403, 404].includes((await call(U.manager, 'DELETE', `/receipts/${old.id}`)).s));
ok('saying no needs a reason', (await call(U.manager, 'POST', `/receipts/${old.id}/late-request/reject`, {})).s === 400);
const anaBefore = await lastNote(U.ana);
ok('the Admin says no', (await call(U.manager, 'POST', `/receipts/${old.id}/late-request/reject`, { note: 'Claim this one in the old run' })).s === 200);
let o = await get(U.ana, old);
ok('it stays a draft, with the Admin’s reason', o.status === 'draft' && o.lateRequest?.status === 'rejected' && /old run/.test(o.lateRequest.decisionNote));
ok('the Med Ref is told', (await since(U.ana, anaBefore)).some((n) => n.receiptId === old.id && /did not accept/.test(n.text)));
ok('the Admin cannot open it any more', (await call(U.manager, 'GET', `/receipts/${old.id}`)).s === 404);

console.log('\nChanging the date or amount cancels a request');
await call(U.ana, 'POST', `/receipts/${old.id}/late-request`, { reason: 'Asking once more, please' });
await edit(U.ana, await get(U.ana, old), { amount: 91 });
o = await get(U.ana, old);
ok('a new amount cancels the waiting request', o.lateRequest === null);
ok('so it cannot be accepted', [404, 409].includes((await call(U.manager, 'POST', `/receipts/${old.id}/late-request/accept`, {})).s));
await call(U.ana, 'POST', `/receipts/${old.id}/late-request`, { reason: 'Third and last time' });
await edit(U.ana, await get(U.ana, old), { reasonForSpending: 'Only the reason changed' });
ok('changing something else keeps it', (await get(U.ana, old)).lateRequest?.status === 'pending');

console.log('\nAccepting');
const anaB2 = await lastNote(U.ana);
const lizaB = await lastNote(U.liza);
ok('an answer meant for an earlier request is refused', err(await call(U.manager, 'POST', `/receipts/${old.id}/late-request/accept`, { requestId: 999999 })) === 'REQUEST_CHANGED');
const asking = (await get(U.manager, old)).lateRequest.id;
const acc = await call(U.manager, 'POST', `/receipts/${old.id}/late-request/accept`, { requestId: asking });
ok('the Admin accepts: it is submitted into the batch', acc.s === 200 && acc.d.receipt.status === 'submitted' && acc.d.receipt.batch?.id === A1.id, JSON.stringify(acc.d));
ok('marked as accepted late, with the reason', !!acc.d.receipt.batchLateAt && /Third and last/.test(acc.d.receipt.batchLateNote));
ok('the Med Ref is told, and the Checker', (await since(U.ana, anaB2)).some((n) => /accepted/.test(n.text)) && (await since(U.liza, lizaB)).some((n) => n.receiptId === old.id));
ok('accepting again is refused', err(await call(U.manager, 'POST', `/receipts/${old.id}/late-request/accept`, {})) === 'NO_REQUEST');
const wd = await act(U.ana, old, 'withdraw', 'Fix a word');
ok('withdrawn, it remembers the batch and the acceptance', wd.s === 200 && !wd.d.receipt.batch && wd.d.receipt.wantBatch?.id === A1.id && wd.d.receipt.place.blocked === false);
const back = await send(U.ana, old);
ok('sent again unchanged, it goes straight back', back.s === 200 && back.d.receipt.batch?.id === A1.id);
await act(U.ana, old, 'withdraw', 'Change the amount');
await edit(U.ana, await get(U.ana, old), { amount: 95 });
o = await get(U.ana, old);
ok('with a new amount it needs an admin again', o.place.blocked === true && !o.batchLateAt && !o.wantBatch);
ok('and cannot just be submitted', err(await send(U.ana, old)) === 'BATCH_DATE');

console.log('\nWhat stops a batch being closed');
ok('only its Med Ref closes it', [403, 404].includes((await call(U.mark, 'POST', `/batches/${A1.id}/close`, {})).s) && (await call(U.manager, 'POST', `/batches/${A1.id}/close`, {})).s === 403 && (await call(U.rica, 'POST', `/batches/${A1.id}/close`, {})).s === 403);
const waiting = await draft('ana', 'Unsent today', 21);
const refuse = await call(U.ana, 'POST', `/batches/${A1.id}/close`, {});
ok('an unsubmitted draft of today stops it, and is named', err(refuse) === 'DRAFTS_WAITING' && refuse.d.error.message.includes(waiting.refNo), JSON.stringify(refuse.d));
ok('the batch says a draft is not submitted', (await batch(U.ana, A1.id)).draftsWaiting === 1 && (await mine(U.ana)).draftsWaiting === 1);
ok('others are not told about drafts', (await batch(U.liza, A1.id)).draftsWaiting === 0);
await call(U.ana, 'DELETE', `/receipts/${waiting.id}`);
await call(U.ana, 'POST', `/receipts/${old.id}/late-request`, { reason: 'Still waiting at close' });
const warn = await call(U.ana, 'POST', `/batches/${A1.id}/close`, {});
ok('a waiting request is warned about first', err(warn) === 'REQUESTS_WAITING' && (await mine(U.ana))?.id === A1.id, JSON.stringify(warn.d));

console.log('\nChecking and approving while it is open');
const p1 = await makeInReview(U, 'ana', 'Approved early', 250);
const r1 = await draft('ana', 'Returned one', 60);
await send(U.ana, r1);
const r2 = await draft('ana', 'Waiting one', 70);
await send(U.ana, r2);
await view(U.liza, await get(U.liza, r1));
ok('(set up) one is returned', (await act(U.liza, r1, 'return', 'Take a clearer photo')).s === 200);
ok('approved while the batch is open', p1.status === 'approved' && p1.batch?.id === A1.id && !p1.batch.closedAt && p1.waitsForClose === true);
await view(U.liza, await get(U.liza, first));
const chk = await call(U.liza, 'POST', `/batches/${A1.id}/process`, { action: 'check' });
ok('Check all works while open', chk.s === 200 && chk.d.done === 1, JSON.stringify(chk.d));
await view(U.paolo, await get(U.paolo, first));
const ricaB = await lastNote(U.rica);
const appr = await call(U.paolo, 'POST', `/batches/${A1.id}/process`, { action: 'approve' });
ok('so does Approve all', appr.s === 200 && appr.d.done === 1, JSON.stringify(appr.d));
ok('Accounting is not told it can pay yet', !(await since(U.rica, ricaB)).some((n) => /ready to pay/i.test(n.text)));

console.log('\nNo payment while it is open');
const asRica = await get(U.rica, p1);
ok('Accounting has no Pay button on the receipt', !asRica.actions.some((a) => a.action === 'pay') && asRica.waitsForClose === true);
ok('paying one receipt is refused', err(await pay(U.rica, [asRica])) === 'BATCH_OPEN');
ok('paying the batch is refused', err(await payBatch(U.rica, A1.id, [asRica])) === 'BATCH_OPEN');
const queue = (await call(U.rica, 'GET', '/payments/queue')).d;
ok('Ready to pay leaves it out and says it is waiting', !queue.groups.some((g) => g.receipts.some((r) => r.id === p1.id)) && queue.waitingForClose >= 2);
ok('the batch page offers nothing to pay', (await batch(U.rica, A1.id)).payable.length === 0 && (await batch(U.rica, A1.id)).ready.pay === 0);
const dash = (await call(U.rica, 'GET', '/dashboard')).d;
ok('the dashboard counts only what can be paid', dash.payable.count === queue.totals.count && Math.abs(dash.payable.total - queue.totals.total) < 0.005);

console.log('\nClosing');
const ricaC = await lastNote(U.rica);
const closed = await call(U.ana, 'POST', `/batches/${A1.id}/close`, { cancelRequests: true });
ok('the Med Ref closes it, cancelling the request', closed.s === 200, JSON.stringify(closed.d));
ok('the request is gone', (await get(U.ana, old)).lateRequest === null && !(await call(U.manager, 'GET', '/batches/requests')).d.requests.some((q) => q.receipt.id === old.id));
ok('closing twice is refused', err(await call(U.ana, 'POST', `/batches/${A1.id}/close`, {})) === 'BATCH_CLOSED');
ok('she has no open batch', (await mine(U.ana)) === null);
ok('Accounting is told once', (await since(U.rica, ricaC)).filter((n) => n.batchId === A1.id).length === 1);
const mails = (await call(U.admin, 'GET', '/email-log')).d.items.filter((e) => e.subject.includes(A1.code) && e.to === 'accounting@example.com');
ok('and emailed with the batch template', mails.some((e) => e.template === 'batch_update'), JSON.stringify(mails.map((e) => e.subject)));
const q2 = (await call(U.rica, 'GET', '/payments/queue')).d;
ok('what is approved is now on Ready to pay, without waiting for the rest', q2.groups.some((g) => g.receipts.some((r) => r.id === p1.id)) && q2.batches.some((b) => b.id === A1.id && b.count === 2));
const det = await batch(U.rica, A1.id);
ok('and on the batch page', det.closed && det.payable.length === 2);
const paid = await payBatch(U.rica, A1.id, det.payable);
ok('the batch is paid in one payment', paid.s === 201 && paid.d.payments.length === 1 && paid.d.payments[0].total === 650, JSON.stringify(paid.d));

console.log('\nAfter it is closed');
const fixed = await send(U.ana, r1);
ok('a returned receipt stays in its closed batch and is sent again without a request', fixed.s === 200 && fixed.d.receipt.batch?.id === A1.id, JSON.stringify(fixed.d));
await act(U.ana, r2, 'withdraw', 'Take it back');
const r2back = await send(U.ana, r2);
ok('a withdrawn one goes back to the closed batch it was in', r2back.s === 200 && r2back.d.receipt.batch?.id === A1.id, JSON.stringify(r2back.d));
ok('which still opens nothing new', (await mine(U.ana)) === null);
await act(U.ana, r2, 'withdraw', 'Change it this time');
await edit(U.ana, await get(U.ana, r2), { amount: 71 });
const moved = await send(U.ana, r2);
ok('changed, it goes into a new batch instead', moved.s === 200 && moved.d.receipt.batch.id !== A1.id, JSON.stringify(moved.d));
const A2 = moved.d.receipt.batch;

console.log('\nReopening');
for (const who of ['ana', 'liza', 'rica']) ok(`${who} cannot reopen`, (await call(U[who], 'POST', `/batches/${A1.id}/reopen`, {})).s === 403);
ok('not while the Med Ref has another batch open', err(await call(U.manager, 'POST', `/batches/${A1.id}/reopen`, {})) === 'OWNER_HAS_OPEN');
ok('(set up) the new one is closed', (await call(U.ana, 'POST', `/batches/${A2.id}/close`, {})).s === 200);
ok('the Admin reopens the first', (await call(U.manager, 'POST', `/batches/${A1.id}/reopen`, {})).s === 200 && (await mine(U.ana))?.id === A1.id);
await view(U.liza, await get(U.liza, r1));
await act(U.liza, r1, 'check');
await view(U.paolo, await get(U.paolo, r1));
await act(U.paolo, r1, 'approve');
ok('reopened, it cannot be paid again until closed', err(await pay(U.rica, [await get(U.rica, r1)])) === 'BATCH_OPEN');
ok('and closed again, it can', (await call(U.ana, 'POST', `/batches/${A1.id}/close`, {})).s === 200 && (await pay(U.rica, [await get(U.rica, r1)])).s === 201);

console.log('\nSubmitting while closing');
await closeBatch(U, 'mark');
const base = await draft('mark', 'Race base', 13);
await send(U.mark, base);
const M1 = await mine(U.mark);
const racer = await draft('mark', 'Race entry', 14);
const version = (await get(U.mark, racer)).version;
const [closeRes, subRes] = await Promise.all([
  call(U.mark, 'POST', `/batches/${M1.id}/close`, {}),
  call(U.mark, 'POST', `/receipts/${racer.id}/submit`, { version }),
]);
const after = await get(U.mark, racer);
const m1 = await batch(U.mark, M1.id);
const clean = closeRes.s === 200
  // Closed: the receipt got in before that moment, went to a new batch, or was refused and is still a draft.
  ? m1.closed && (after.batch?.id !== M1.id || new Date(after.submittedAt) <= new Date(m1.closedAt))
  // Not closed: the draft stopped it.
  : err(closeRes) === 'DRAFTS_WAITING' && !m1.closed;
ok('nothing slips into a batch after it is closed', clean, JSON.stringify([closeRes.s, err(closeRes), subRes.s, err(subRes), after.status, after.batch?.code, m1.code]));

console.log('\nA receipt an admin imports');
const csv = `payee,receipt_date,amount,encoder_email\nImported old ${tag},${daysAgo(30)},45,ana.reyes@example.com\n`;
const form = new FormData();
form.append('file', new Blob([csv], { type: 'text/csv' }), 'old.csv');
const prev = await (await fetch(`${B}/imports`, { method: 'POST', headers: H(U.admin, false), body: form })).json();
ok('(set up) the Super Admin imports an old receipt for her', prev.validRows === 1 && (await call(U.admin, 'POST', `/imports/${prev.id}/confirm`, {})).s === 200, JSON.stringify(prev));
const imported = (await call(U.ana, 'GET', `/receipts?q=${encodeURIComponent(`"Imported old ${tag}"`)}`)).d.items[0];
ok('it is accepted whatever its date', imported && (await get(U.ana, imported)).place.blocked === false);

console.log('\nWhen a Med Ref’s account is switched off');
await closeBatch(U, 'mark');
const leftIn = await draft('mark', 'Left behind', 17);
await send(U.mark, leftIn);
const M2 = await mine(U.mark);
const unsent = await draft('mark', 'Never sent', 18);
const markId = (await get(U.mark, leftIn)).encoder.id;
ok('an admin cannot close it while the Med Ref is active', (await call(U.manager, 'POST', `/batches/${M2.id}/close`, {})).s === 403);
ok('(set up) the account is switched off', (await call(U.manager, 'PATCH', `/users/${markId}`, { isActive: false })).s === 200);
ok('then an admin can close it, so it can be paid', (await batch(U.manager, M2.id)).canClose === true && (await call(U.manager, 'POST', `/batches/${M2.id}/close`, {})).s === 200);
ok('(clean up) the account is switched on again', (await call(U.manager, 'PATCH', `/users/${markId}`, { isActive: true })).s === 200);
U.mark = await login('mark.dc@example.com');
await call(U.mark, 'DELETE', `/receipts/${unsent.id}`);

console.log(String.fromCharCode(10) + 'When a Med Ref is given another role');
const roles = (await call(U.admin, 'GET', '/roles')).d.roles;
const roleId = (code) => roles.find((r) => r.code === code).id;
const kept = await draft('mark', 'Before the move', 19);
await send(U.mark, kept);
const M3 = await mine(U.mark);
ok('(set up) the role changes while the batch is open', (await call(U.admin, 'PATCH', `/users/${markId}`, { roleId: roleId('checker') })).s === 200);
ok('an admin can then close it, so it can be paid', (await batch(U.manager, M3.id)).canClose === true && (await call(U.manager, 'POST', `/batches/${M3.id}/close`, {})).s === 200);
ok('(clean up) the role is put back', (await call(U.admin, 'PATCH', `/users/${markId}`, { roleId: roleId('medref') })).s === 200);
U.mark = await login('mark.dc@example.com');

console.log('\nLists, exports and reports');
const filtered = await call(U.admin, 'GET', `/receipts?batchId=${A1.id}`);
ok('the receipts list filters by batch', filtered.d.total === 3 && filtered.d.items.every((r) => r.batch?.id === A1.id));
const exp = await (await fetch(`${B}/receipts/export?format=csv&batchId=${A1.id}`, { headers: H(U.admin, false) })).text();
ok('the receipts export has a Batch column with the code', exp.split('\n')[0].includes('Batch') && exp.includes(A1.code));
const rep = await call(U.admin, 'GET', `/reports/preview?from=${daysAgo(10)}&to=${today()}&batchId=${A1.id}`);
ok('a report can be limited to one batch', rep.s === 200 && rep.d.count === filtered.d.total);

done();
