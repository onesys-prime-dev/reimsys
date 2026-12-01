// Hostile and nonsense input to every write, as every kind of user, must be refused politely: never a 500, never a stack trace.
// (Found by the full scan: a huge id in "mark notifications read" crashed the server.) Needs the API (4000) and the seed applied.
import { B, H, call, checker, loginAll, makeDraft } from './payment-helpers.mjs';
const { ok, done } = checker();
const U = await loginAll();
console.log('Emoji exactly where long text is cut short');
const FACE = '\u{1F600}';
const view = (c, r) => fetch(B + '/receipts/' + r.id + '/evidence/' + r.evidence[0].id + '/file?mode=view', { headers: H(c, false) });
const search = await call(U.admin, 'GET', '/receipts?q=' + encodeURIComponent('a'.repeat(59) + FACE));
ok('a search word cut at its emoji still searches', search.s === 200, String(search.s));
let r = await makeDraft(U, 'ana', 'Emoji notes', 100);
r = (await call(U.ana, 'POST', '/receipts/' + r.id + '/submit', { version: r.version })).d.receipt;
for (const [pad, label] of [['a'.repeat(119), 'at the 120th letter'], ['x', 'all the way through']]) {
  const c = await call(U.liza, 'POST', '/receipts/' + r.id + '/comments', { body: pad + FACE.repeat(80) });
  ok('a comment with an emoji ' + label + ' is saved without an error', c.s === 201, String(c.s));
}
await view(U.liza, r);
r = (await call(U.liza, 'POST', '/receipts/' + r.id + '/check', { version: r.version })).d.receipt;
await view(U.paolo, r);
const no = await call(U.paolo, 'POST', '/receipts/' + r.id + '/disapprove', { version: r.version, note: FACE.repeat(200) });
ok('disapproving with a long emoji note answers properly', no.s === 200, no.s + ' ' + JSON.stringify(no.d?.error));
const told = await call(U.ana, 'GET', '/notifications');
ok('and the Med Ref is told', (told.d.items ?? told.d.notifications ?? []).some((n) => n.text.startsWith(r.refNo) && n.text.includes('was disapproved')), JSON.stringify(told.d).slice(0, 200));
console.log('\nHostile and nonsense input');
const long = 'A'.repeat(200_000);
const bodies = [{}, [], null, 'str', { text: long, note: long, name: long, payee: long, email: long }, { id: -1, version: -1, amount: -5, text: '\u0000', note: "'; DROP TABLE users;--" }, { version: 'abc', amount: 'NaN', issues: 'x', ids: 'x' }, { amount: 1e309, version: 1e309 }, { issues: [null, {}, 7], ids: [null, 'a', {}, 1e99], receiptId: 1e99, lines: 5 }];
// Ids point at nothing, so a write that slips through changes no real record.
const writes = [['POST', '/receipts'], ['PATCH', '/receipts/999999'], ['DELETE', '/receipts/999999'], ...['submit', 'check', 'return', 'approve', 'request', 'disapprove', 'reserve', 'comments', 'copy'].map((a) => ['POST', `/receipts/999999/${a}`]), ['POST', '/receipts/bulk'], ['PATCH', '/me'], ['PATCH', '/me/preferences'], ['POST', '/me/privacy'], ['POST', '/notifications/read'], ['POST', '/payments'], ['POST', '/reports'], ['POST', '/imports'], ['POST', '/imports/999999/confirm'], ['POST', '/users'], ['PATCH', '/users/999999'], ['POST', '/roles'], ['PATCH', '/roles/999999'], ['PUT', '/roles/999999/permissions'], ['POST', '/auth/forgot'], ['POST', '/auth/reset'], ['POST', '/email-log/999999/retry']];
let bad = 0;
for (const who of ['ana', 'liza', 'paolo', 'rica', 'admin']) for (const [m, p] of writes) for (const b of bodies) {
  const r = await fetch(B + p, { method: m, headers: H(U[who]), body: JSON.stringify(b) });
  const t = await r.text();
  if (r.status >= 500 || /node_modules|PrismaClient|SQLSTATE|\s+at\s+\S+\s+\(/.test(t)) { bad++; console.log('   ', who, m, p, r.status, t.slice(0, 100)); }
}
ok(`no 500 or leaked internals across ${5 * writes.length * bodies.length} hostile requests`, bad === 0, `${bad} bad`);
for (const bad2 of ['abc', '-1', '1e9', '99999999999999999999', '%00', '..%2f..%2fetc']) for (const base of ['/receipts/', '/users/', '/reports/', '/payments/', '/roles/']) {
  const r = await fetch(B + base + bad2, { headers: H(U.admin) });
  ok(`GET ${base}${bad2} is refused, not a crash`, r.status < 500, String(r.status));
}

console.log('\nAddresses typed by hand, and requests the app would never send');
for (const [path, want] of [['/audit?page=1e308', 200], ['/audit?from=2026-13-45', 400], ['/audit?to=abc', 400], ['/audit/export?from=2026-02-30', 400], ['/audit?actorId=abc', 200], ['/email-log?page=1e308', 200], ['/dashboard/tax-impact?from=2026-13-45&to=abc', 200], ['/dashboard/tax-impact?employeeId=99999999999999999999', 200], ['/users?roleId=abc', 200], ['/users/abc/photo', 404], ['/users/99999999999999999999/photo', 404]]) {
  const r = await fetch(B + path, { headers: H(U.admin) });
  ok(path + ' answers ' + want, r.status === want, String(r.status));
}
const deep = '['.repeat(20_000) + ']'.repeat(20_000);
const nested = await fetch(B + '/batches', { method: 'POST', headers: H(U.admin), body: deep });
ok('lists nested thousands deep are refused politely', nested.status === 400, String(nested.status));
const half = await fetch(B + '/receipts/999999/comments', { method: 'POST', headers: H(U.ana), body: '{"body":"half \\ud800"}' });
ok('half an emoji on its own does not crash anything', half.status < 500, String(half.status));

done();
