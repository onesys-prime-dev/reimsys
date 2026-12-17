// Gaps found by reading the whole system, each one now closed: who may act on a higher account, the sign-in lock under many guesses at once,
// impossible dates, copying a receipt whose file is gone, editing while submitting,
// old password links, and what a profile photo really is.
// Needs the API (4000, started with RATE_LIMIT_OFF=1), the seeded users and the MySQL tools of XAMPP. Run from the project folder: node e2e/safety-fixes.mjs
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { B, F, H, ORIGIN, PNG, call, checker, login, loginAll, makeDraft, today } from './payment-helpers.mjs';

const { ok, done } = checker();
const U = await loginAll();
const boss = await login('manager@example.com');
const stamp = Date.now().toString().slice(-6);
const sql = (q) => {
  const r = spawnSync(process.env.MYSQL ?? 'C:/xampp/mysql/bin/mysql.exe', ['-uroot', 'reimsys', '-N', '-B', '--raw', '-e', q], { encoding: 'utf8', maxBuffer: 1 << 24 });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};
const storage = path.resolve('apps/api/storage');

const post = async (cookie, url, body) => {
  const r = await fetch(B + url, { method: 'POST', headers: H(cookie), body: JSON.stringify(body) });
  return { s: r.status, d: await r.json().catch(() => null), cookie: r.headers.get('set-cookie')?.split(';')[0] };
};
const upload = async (cookie, url, field, buf, name, type) => {
  const f = new FormData();
  f.append(field, new Blob([buf], { type }), name);
  const r = await fetch(B + url, { method: 'POST', headers: H(cookie, false), body: f });
  return { s: r.status, d: await r.json().catch(() => null) };
};
const roles = (await call(boss, 'GET', '/roles')).d.roles;
const roleId = (name) => roles.find((r) => r.name === name).id;
/** A throwaway person with a temporary password, made by the Super Admin. */
let made = 0;
async function person(label) {
  const email = `fix.${label}.${stamp}.${++made}@example.com`;
  const r = await call(U.admin, 'POST', '/users', { name: `Fix ${label} ${stamp}`, email, roleId: roleId('Med Ref') });
  if (r.s !== 201) throw new Error('could not make a user: ' + JSON.stringify(r.d));
  return { id: r.d.user.id, email, password: r.d.temporaryPassword };
}
const signIn = (p, password = p.password) => post('', '/auth/login', { email: p.email, password });

console.log('An Admin and the Super Admin account');
const everyone = (await call(U.admin, 'GET', '/users')).d.users;
const superUser = everyone.find((u) => u.email === 'admin@example.com');
const peek = await call(boss, 'GET', `/users/${superUser.id}/sessions`);
ok('an Admin cannot see the devices of the Super Admin', peek.s === 403);
ok('nor sign the Super Admin out', (await call(boss, 'DELETE', `/users/${superUser.id}/sessions`)).s === 403);
ok('so the Super Admin stays signed in', (await call(U.admin, 'GET', '/me')).s === 200);
ok('nor unlock the Super Admin', (await call(boss, 'POST', `/users/${superUser.id}/unlock`)).s === 403);
// Signed in again if that went through, so the rest can still be checked.
if ((await call(U.admin, 'GET', '/me')).s !== 200) U.admin = await login('admin@example.com');
const junior = await person('junior');
ok('an Admin still can for a lower role', (await call(boss, 'GET', `/users/${junior.id}/sessions`)).s === 200 && (await call(boss, 'DELETE', `/users/${junior.id}/sessions`)).s === 200 && (await call(boss, 'POST', `/users/${junior.id}/unlock`)).s === 200);
ok('a person who does not exist is "not found"', (await call(boss, 'POST', '/users/999999/unlock')).s === 404 && (await call(boss, 'GET', '/users/999999/sessions')).s === 404);

console.log('\nThe lock after wrong passwords');
const guessed = await person('guessed');
const burst = await Promise.all(Array.from({ length: 15 }, (_, i) => signIn(guessed, `Wrong-guess-${i}-x`)));
const tried = burst.filter((r) => r.s === 401).length;
ok('of 15 guesses sent at once, at most 5 are even compared', tried <= 5 && burst.every((r) => r.s === 401 || r.s === 423));
ok('and the account is locked, also for the right password', (await signIn(guessed)).s === 423);
const slow = await person('slow');
const five = [];
for (let i = 0; i < 5; i++) five.push((await signIn(slow, 'Wrong-guess-x1')).s);
ok('one at a time, the fifth wrong password locks', five.every((s) => s === 401) && (await signIn(slow)).s === 423);
ok('the lock is written in the audit log once', sql(`SELECT COUNT(*) FROM auditlog WHERE action = 'auth.locked' AND entityId IN ('${guessed.id}', '${slow.id}')`) === '2');
const careless = await person('careless');
const fourWrong = async () => { for (let i = 0; i < 4; i++) await signIn(careless, 'Wrong-guess-x1'); };
await fourWrong();
const first = await signIn(careless);
await fourWrong();
ok('four mistakes then the right password signs in, and starts the count again', first.s === 200 && (await signIn(careless)).s === 200);
const lockLines = (p) => sql(`SELECT COUNT(*) FROM auditlog WHERE action = 'auth.locked' AND entityId = '${p.id}'`);
const busy = await person('busy');
sql(`UPDATE user SET failedAttempts = 4 WHERE id = ${busy.id}`);
const together = await Promise.all(Array.from({ length: 6 }, () => signIn(busy)));
ok('the right password sent several times at once never locks the account', together.some((x) => x.s === 200) && lockLines(busy) === '0' && (await signIn(busy)).s === 200);
const stuck = await person('stuck');
sql(`UPDATE user SET failedAttempts = 5, updatedAt = UTC_TIMESTAMP(3) - INTERVAL 1 HOUR WHERE id = ${stuck.id}`);
ok('tries that were never finished (the server stopped) still end in a lock, which runs out', (await signIn(stuck)).s === 423 && lockLines(stuck) === '1');

console.log('\nDates that do not exist');
const bad = await call(U.ana, 'POST', '/receipts', { payee: 'Bad date ' + stamp, receiptDate: '2026-02-30', amount: 10, ...F });
ok('February 30 is refused, not saved as March 2', bad.s === 400 && /valid date/i.test(bad.d?.error?.message ?? ''));
ok('a real leap day is accepted', (await call(U.ana, 'POST', '/receipts', { payee: 'Leap day ' + stamp, receiptDate: '2024-02-29', amount: 10, ...F })).s === 201);
ok('the list refuses an impossible date filter', (await call(U.ana, 'GET', '/receipts?from=2026-04-31')).s === 400);

console.log('\nCopying a receipt whose file is gone');
let r = await makeDraft(U, 'ana', 'Copy gone', 90);
r = (await upload(U.ana, `/receipts/${r.id}/evidence`, 'files', Buffer.concat([PNG, Buffer.from('second' + stamp)]), 'second.png', 'image/png')).d.receipt;
r = (await call(U.ana, 'POST', `/receipts/${r.id}/submit`, { version: r.version })).d.receipt;
await fetch(`${B}/receipts/${r.id}/evidence/${r.evidence[0].id}/file?mode=view`, { headers: H(U.liza, false) });
r = (await call(U.liza, 'POST', `/receipts/${r.id}/check`, { version: r.version })).d.receipt;
await fetch(`${B}/receipts/${r.id}/evidence/${r.evidence[0].id}/file?mode=view`, { headers: H(U.paolo, false) });
r = (await call(U.paolo, 'POST', `/receipts/${r.id}/disapprove`, { version: r.version, note: 'Not allowed.' })).d.receipt;
const gone = path.join(storage, sql(`SELECT storedName FROM receiptevidence WHERE id = ${r.evidence[0].id}`));
ok('found the stored file to remove', fs.existsSync(gone));
if (fs.existsSync(gone)) fs.renameSync(gone, gone + '.hidden');
const copy = await call(U.ana, 'POST', `/receipts/${r.id}/copy`);
ok('the copy is still made', copy.s === 201, copy.s);
ok('with the file that is there, and a note naming the one that is not', copy.d?.receipt?.evidence?.length === 1 && copy.d.receipt.evidence[0].fileName === 'second.png' && /receipt\.png/.test(copy.d?.warnings?.[0] ?? ''));
if (fs.existsSync(gone + '.hidden')) fs.renameSync(gone + '.hidden', gone);

console.log('\nEditing while submitting');
const body = (x, extra = {}) => ({ payee: x.payee, receiptDate: x.receiptDate, amount: x.amount, ...F, ...extra });
const get = async (id) => (await call(U.ana, 'GET', `/receipts/${id}`)).d.receipt;
let d = await makeDraft(U, 'ana', 'Versions', 50);
const edited = (await call(U.ana, 'PATCH', `/receipts/${d.id}`, body(d, { amount: 51 }))).d.receipt;
ok('saving an edit gives the receipt a new version', edited.version > d.version);
ok('so a submit made from before the edit is refused', (await call(U.ana, 'POST', `/receipts/${d.id}/submit`, { version: d.version })).d?.error?.code === 'RECORD_CHANGED');
const added = await upload(U.ana, `/receipts/${d.id}/evidence`, 'files', Buffer.concat([PNG, Buffer.from('more' + stamp)]), 'more.png', 'image/png');
ok('adding a photo leaves the time of the last edit alone', added.s === 201 && added.d.receipt.updatedAt === edited.updatedAt);
const removed = (await call(U.ana, 'DELETE', `/receipts/${d.id}/evidence/${added.d.receipt.evidence[1].id}`)).d.receipt;
ok('removing one gives a new version, and also leaves that time alone', removed.version > added.d.receipt.version && removed.updatedAt === edited.updatedAt);
ok('and a submit made from before the removal is refused', (await call(U.ana, 'POST', `/receipts/${d.id}/submit`, { version: added.d.receipt.version })).d?.error?.code === 'RECORD_CHANGED');
ok('the receipt as it is now submits', (await call(U.ana, 'POST', `/receipts/${d.id}/submit`, { version: removed.version })).s === 200);
ok('and then cannot be edited, given a photo or lose one', (await call(U.ana, 'PATCH', `/receipts/${d.id}`, body(d))).s === 409
  && (await upload(U.ana, `/receipts/${d.id}/evidence`, 'files', Buffer.concat([PNG, Buffer.from('late' + stamp)]), 'late.png', 'image/png')).s === 409
  && (await call(U.ana, 'DELETE', `/receipts/${d.id}/evidence/${removed.evidence[0].id}`)).s === 409);

// Both at the same moment, many times: whatever order they land in, what was submitted passed the submit checks.
let unchecked = 0, noProof = 0, deletedAfter = 0;
for (let i = 0; i < 12; i++) {
  const a = await makeDraft(U, 'ana', `Race edit ${i}`, 60);
  await Promise.all([call(U.ana, 'PATCH', `/receipts/${a.id}`, body(a, { chargeLocationId: null })), call(U.ana, 'POST', `/receipts/${a.id}/submit`, { version: a.version })]);
  const x = await get(a.id);
  if (x.status === 'submitted' && !x.form.chargeLocation) unchecked++;
  const b = await makeDraft(U, 'ana', `Race photo ${i}`, 61);
  await Promise.all([call(U.ana, 'DELETE', `/receipts/${b.id}/evidence/${b.evidence[0].id}`), call(U.ana, 'POST', `/receipts/${b.id}/submit`, { version: b.version })]);
  const y = await get(b.id);
  if (y.status === 'submitted' && !y.evidence.length) noProof++;
  const c = await makeDraft(U, 'ana', `Race delete ${i}`, 62);
  const [gonner, sent] = await Promise.all([call(U.ana, 'DELETE', `/receipts/${c.id}`), call(U.ana, 'POST', `/receipts/${c.id}/submit`, { version: c.version })]);
  if (gonner.s === 200 && sent.s === 200) deletedAfter++;
}
ok(`an edit racing a submit never sends an unchecked receipt (${unchecked} of 12 did)`, unchecked === 0);
ok(`a photo removed during a submit never leaves a receipt without proof (${noProof} of 12 did)`, noProof === 0);
ok(`a draft is never deleted after it was submitted (${deletedAfter} of 12 were)`, deletedAfter === 0);

// A photo that arrives while its draft is being deleted must not stay on the disk with nothing pointing at it.
let left = 0;
for (let i = 0; i < 12; i++) {
  const x = await makeDraft(U, 'ana', `Race upload ${i}`, 63);
  const form = new FormData();
  for (let n = 0; n < 3; n++) form.append('files', new Blob([Buffer.concat([PNG, Buffer.from(`${stamp}-${i}-${n}`)])], { type: 'image/png' }), `extra${n}.png`);
  const sending = fetch(`${B}/receipts/${x.id}/evidence`, { method: 'POST', headers: H(U.ana, false), body: form });
  await Promise.all([sending, new Promise((res) => setTimeout(res, i * 3)).then(() => call(U.ana, 'DELETE', `/receipts/${x.id}`))]);
  const folder = path.join(storage, 'evidence', String(x.id));
  if (sql(`SELECT COUNT(*) FROM receipt WHERE id = ${x.id}`) === '0' && fs.existsSync(folder)) left += fs.readdirSync(folder).length;
}
ok(`deleting a draft while a photo arrives leaves no file behind (${left} left)`, left === 0);

console.log('\nOld password links');
/** The link in the newest password email to this person. */
const linkOf = (p) => /\/reset\?token=([A-Za-z0-9_%-]+)/.exec(sql(`SELECT body FROM emaillog WHERE toEmail = '${p.email}' ORDER BY id DESC LIMIT 1`))?.[1];
const works = async (token) => (await (await fetch(`${B}/auth/reset/check?token=${token}`, { headers: { origin: ORIGIN } })).json()).valid;
const reset = await person('reset');
const link1 = linkOf(reset);
ok('the invitation link works', !!link1 && (await works(link1)));
await call(U.admin, 'POST', `/users/${reset.id}/reset-password`);
ok('after an Admin resets the password it no longer does', (await works(link1)) === false);
const own = await person('own');
const link2 = linkOf(own);
const session = await signIn(own);
ok('another invitation link works', session.s === 200 && (await works(link2)));
const changed = await post(session.cookie, '/me/password', { currentPassword: own.password, newPassword: 'Fresh-words-2468' });
ok('after the person changes their own password it no longer does', changed.s === 200 && (await works(link2)) === false);
const left2 = await person('left');
const link3 = linkOf(left2);
await call(U.admin, 'PATCH', `/users/${left2.id}`, { isActive: false });
await call(U.admin, 'PATCH', `/users/${left2.id}`, { isActive: true });
ok('switching an account off ends its link for good, also after it is switched on again', !!link3 && (await works(link3)) === false);

console.log('\nWhat a profile photo really is');
const fake = await upload(U.mark, '/me/photo', 'photo', Buffer.from('<html><script>alert(1)</script></html>'), 'x.png', 'image/png');
ok('a page of text called a PNG is refused', fake.s === 400 && fake.d?.error?.code === 'BAD_IMAGE');
ok('a PDF called a JPG is refused', (await upload(U.mark, '/me/photo', 'photo', Buffer.from('%PDF-1.7 not a picture'), 'x.jpg', 'image/jpeg')).s === 400);
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32)]);
const mislabelled = await upload(U.mark, '/me/photo', 'photo', jpeg, 'x.png', 'image/png');
const shown = await fetch(`${B}/users/${mislabelled.d?.user?.id}/photo`, { headers: H(U.mark, false) });
ok('a JPG called a PNG is kept as what it is', mislabelled.s === 200 && shown.headers.get('content-type') === 'image/jpeg');
await call(U.mark, 'DELETE', '/me/photo');

// What this run added stops showing up: its throwaway people are switched off.
for (const u of (await call(U.admin, 'GET', `/users?q=${encodeURIComponent(stamp)}&active=true`)).d.users.filter((x) => x.email.startsWith('fix.'))) await call(U.admin, 'PATCH', `/users/${u.id}`, { isActive: false });

done();
