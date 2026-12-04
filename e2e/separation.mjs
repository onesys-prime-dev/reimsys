// Checks that nobody can take two steps on the same receipt: check then approve, or check/approve then pay. Needs the API (4000).
// No demo account has two of these rights, so the Checker and Approver roles are given the extra ones for the length of this check, and put back after.
// Usage: node e2e/separation.mjs
import { call, checker, closeBatch, loginAll, makeDraft, pay, B, H } from './payment-helpers.mjs';

const { ok, done } = checker();
const U = await loginAll();
const code = (r) => r.d?.error?.code;
const look = (c, r) => fetch(`${B}/receipts/${r.id}/evidence/${r.evidence[0].id}/file?mode=view`, { headers: H(c, false) });
const fresh = async (id) => (await call(U.ana, 'GET', `/receipts/${id}`)).d.receipt;
const submitted = async (name) => {
  const r = await makeDraft(U, 'ana', name, 310);
  return (await call(U.ana, 'POST', `/receipts/${r.id}/submit`, { version: r.version })).d.receipt;
};

const roles = (await call(U.admin, 'GET', '/roles')).d.roles;
const grants = (await call(U.admin, 'GET', '/permissions')).d.grants;
const extra = { Checker: ['review.decide', 'payment.mark'], Approver: ['payment.mark'] };
const before = [];
try {
  for (const [name, add] of Object.entries(extra)) {
    const role = roles.find((r) => r.name === name);
    const codes = grants[role.id];
    before.push({ id: role.id, codes });
    const res = await call(U.admin, 'PUT', `/roles/${role.id}/permissions`, { codes: [...new Set([...codes, ...add])] });
    ok(`the ${name} role is given the extra rights for this check`, res.s === 200, JSON.stringify(res.d?.error));
  }

  console.log('Checking and then approving');
  const r = await submitted('Same person A');
  await look(U.liza, r);
  const checked = await call(U.liza, 'POST', `/receipts/${r.id}/check`, { version: r.version });
  ok('a person with both rights can check', checked.s === 200, JSON.stringify(checked.d?.error));
  await look(U.liza, checked.d.receipt);
  const own = await call(U.liza, 'POST', `/receipts/${r.id}/approve`, { version: checked.d.receipt.version });
  ok('the person who checked cannot also approve', own.s === 403 && code(own) === 'SAME_PERSON', JSON.stringify(own.d?.error));
  ok('nor disapprove', code(await call(U.liza, 'POST', `/receipts/${r.id}/disapprove`, { version: checked.d.receipt.version, note: 'no' })) === 'SAME_PERSON');
  await look(U.paolo, checked.d.receipt);
  const other = await call(U.paolo, 'POST', `/receipts/${r.id}/approve`, { version: checked.d.receipt.version });
  ok('a different approver can', other.s === 200, JSON.stringify(other.d?.error));

  console.log('Paying');
  await closeBatch(U, 'ana');
  const ready = await fresh(r.id);
  ok('the person who checked cannot pay it either', code(await pay(U.liza, [ready])) === 'SAME_PERSON');
  ok('nor the person who approved it', code(await pay(U.paolo, [ready])) === 'SAME_PERSON');
  const paid = await pay(U.rica, [ready]);
  ok('the Accounting user can', paid.s === 201, JSON.stringify(paid.d?.error));

  console.log('Normal flow is untouched');
  const n = await submitted('Different people');
  await look(U.liza, n);
  const c = await call(U.liza, 'POST', `/receipts/${n.id}/check`, { version: n.version });
  await look(U.paolo, c.d.receipt);
  const a = await call(U.paolo, 'POST', `/receipts/${n.id}/approve`, { version: c.d.receipt.version });
  await closeBatch(U, 'ana');
  const last = await pay(U.rica, [await fresh(n.id)]);
  ok('check, approve and pay by three different people works', a.s === 200 && last.s === 201, JSON.stringify(last.d?.error ?? a.d?.error));
} finally {
  for (const b of before) await call(U.admin, 'PUT', `/roles/${b.id}/permissions`, { codes: b.codes });
}
done();
