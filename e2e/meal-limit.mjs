// The daily meal receipt limit, through the API and in Chrome: one meal receipt a day sent on the day, the request to an admin for a
// second or a late one, returned and withdrawn receipts, two sends at once, the admin's settings, and imports.
// Needs the API (4000) with the built web app or the web app (5173), the seed, the Settings at their defaults, no meal receipt sent today
// by the demo Med Refs, and MYSQL pointing at that test database's client. It changes settings and dates directly, so use it on a test
// database only. Usage: MYSQL=... node e2e/meal-limit.mjs [screenshot-dir]
import { chromium } from 'playwright';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chooseCharge, pastCode, toLastStep } from './form-helpers.mjs';
import { B, F, H, PNG, call, closeBatch, daysAgo, login, loginAll, tag, today } from './payment-helpers.mjs';

if (!process.env.MYSQL) { console.log('  FAIL set MYSQL to the test database’s client first'); process.exit(1); }
const sql = (q) => { const r = spawnSync(process.env.MYSQL, ['-uroot', 'reimsys', '-N', '-B', '--raw', '-e', q], { encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
const OUT = process.argv[2] ?? path.join(os.tmpdir(), 'reimsys-meal-shots');
fs.mkdirSync(OUT, { recursive: true });

let failed = 0;
const ok = (name, cond, extra = '') => { console.log(cond ? '  ok  ' : '  FAIL', name, cond ? '' : extra); if (!cond) failed++; };
const U = await loginAll();
U.manager = await login('manager@example.com');
const word = tag.split(' ').pop();
const err = (res) => res.d?.error?.code;
const msg = (res) => res.d?.error?.message ?? '';
const get = async (who, r) => (await call(U[who], 'GET', `/receipts/${r.id}`)).d?.receipt;
const send = async (who, r) => call(U[who], 'POST', `/receipts/${r.id}/submit`, { version: (await get(who, r)).version });
const act = async (who, r, action, note) => call(U[who], 'POST', `/receipts/${r.id}/${action}`, { version: (await get(who, r)).version, ...(note ? { note } : {}) });
const mine = async (who) => (await call(U[who], 'GET', '/batches/mine')).d.open;
const check = async (who, classification, date, id) => (await call(U[who], 'GET', `/receipts/meal-check?classification=${classification}&date=${date}${id ? `&id=${id}` : ''}`)).d?.meal;
const ask = (who, r, reason) => call(U[who], 'POST', `/receipts/${r.id}/late-request`, { reason });
const accept = (r, requestId) => call(U.manager, 'POST', `/receipts/${r.id}/late-request/accept`, requestId ? { requestId } : {});
const seeFiles = async (who, r) => { const x = await get('ana', r).catch(() => null) ?? await get(who, r); await fetch(`${B}/receipts/${r.id}/evidence/${x.evidence[0].id}/file?mode=view`, { headers: H(U[who], false) }); };

async function draft(who, name, classification = 'meal_personal', receiptDate = today(), amount = 150) {
  const made = await call(U[who], 'POST', '/receipts', { payee: `${name} ${tag}`, receiptDate, amount, ...F, classification });
  if (made.s !== 201) throw new Error(`could not make ${name}: ${made.s} ${JSON.stringify(made.d)}`);
  const f = new FormData();
  f.append('files', new Blob([Buffer.concat([PNG, Buffer.from(name + tag + Math.random())])], { type: 'image/png' }), 'receipt.png');
  return (await (await fetch(`${B}/receipts/${made.d.receipt.id}/evidence`, { method: 'POST', headers: H(U[who], false), body: f })).json()).receipt;
}
const edit = async (who, r, changes) => {
  const x = await get(who, r);
  return call(U[who], 'PATCH', `/receipts/${r.id}`, { payee: x.payee, receiptDate: x.receiptDate, amount: x.amount, ...F, classification: x.form.classification, ...changes });
};

const original = (await call(U.admin, 'GET', '/app-settings')).d.settings;
const set = (changes) => call(U.admin, 'PUT', '/app-settings', { ...original, ...changes });

let browser;
try {
  await closeBatch(U, 'ana');
  await closeBatch(U, 'mark');

  console.log('The rule as it comes');
  ok('one a day, on the day, for the two meal classifications', original.mealPerDay === 1 && original.mealLateDays === 0 && original.mealClassifications === 'meal_personal,representation_meal', JSON.stringify([original.mealPerDay, original.mealLateDays, original.mealClassifications]));
  ok('a Med Ref cannot change it', (await call(U.ana, 'PUT', '/app-settings', { ...original, mealPerDay: 9 })).s === 403);
  ok('an emptied number or no ticked classification is refused', (await set({ mealPerDay: '' })).s === 400 && (await set({ mealClassifications: '' })).s === 400);
  const free = await check('ana', 'meal_personal', today());
  if (free.blocked) throw new Error('this check needs a database with no meal receipt sent today');
  ok('the form is told a first meal today is fine', free.applies === true && free.blocked === false && /one a day/.test(free.rule));
  ok('and that fuel is no meal', (await check('ana', 'fuel', today())).applies === false);
  ok('a bad date is refused', (await call(U.ana, 'GET', '/receipts/meal-check?classification=meal_personal&date=2026-13-45')).s === 400);
  ok('only a Med Ref can ask', (await call(U.liza, 'GET', `/receipts/meal-check?classification=meal_personal&date=${today()}`)).s === 403);

  console.log('\nOne a day');
  const a1 = await draft('ana', 'Lunch', 'meal_personal');
  const a2 = await draft('ana', 'Client dinner', 'representation_meal');
  ok('drafts do not count', (await check('ana', 'representation_meal', today(), a2.id)).blocked === false);
  ok('somebody else’s receipt cannot be asked about', [403, 404].includes((await call(U.mark, 'GET', `/receipts/meal-check?classification=meal_personal&date=${today()}&id=${a1.id}`)).s));
  const s1 = await send('ana', a1);
  ok('the first meal of the day is sent', s1.s === 200 && s1.d.receipt.status === 'submitted' && s1.d.receipt.mealException === null, JSON.stringify(s1.d));
  const s2 = await send('ana', a2);
  ok('a second one is refused, naming the first', s2.s === 409 && err(s2) === 'MEAL_RULE' && msg(s2).includes(a1.refNo) && /Ask for it to be accepted/.test(msg(s2)), JSON.stringify(s2.d));
  const a2now = await get('ana', a2);
  ok('it stays a draft, and its page is told why', a2now.status === 'draft' && a2now.meal?.blocked === true && a2now.meal.problems.join() === 'second' && a2now.place.blocked === false);
  ok('something that is not a meal still goes', (await send('ana', await draft('ana', 'Petrol', 'fuel'))).s === 200);
  const m1 = await draft('mark', 'Mark lunch');
  ok('the number is for each person', (await send('mark', m1)).s === 200);

  console.log('\nAsking an admin for a second one');
  const asked = await ask('ana', a2, 'Doctor asked to meet over dinner');
  ok('it can be asked about, as a second meal', asked.s === 201 && asked.d.receipt.lateRequest.kinds.join() === 'meal_second', JSON.stringify(asked.d));
  await edit('ana', a2, { description: 'with the doctor' });
  ok('changing something else keeps the request', (await get('ana', a2)).lateRequest?.status === 'pending');
  await edit('ana', a2, { amount: 175 });
  ok('changing the amount cancels it', (await get('ana', a2)).lateRequest === null);
  await ask('ana', a2, 'Doctor asked to meet over dinner');
  await edit('ana', a2, { classification: 'fuel' });
  const asFuel = await get('ana', a2);
  ok('no longer calling it a meal cancels it, and then nothing stops it', asFuel.lateRequest === null && asFuel.meal === null);
  await edit('ana', a2, { classification: 'representation_meal' });
  const q2 = (await ask('ana', a2, 'Doctor asked to meet over dinner')).d.receipt.lateRequest;
  const listed = (await call(U.manager, 'GET', '/batches/requests')).d.requests.find((x) => x.receipt.id === a2.id);
  ok('the admin’s list says what is asked', listed?.kinds.join() === 'meal_second', JSON.stringify(listed));
  const seen = await get('manager', a2);
  ok('the admin sees which receipt already has the day', seen.canAnswerRequest === true && seen.meal?.message?.includes(a1.refNo));
  const ya = await accept(a2, q2.id);
  ok('accepting sends it, marked Extra meal, not late for the batch', ya.s === 200 && ya.d.receipt.status === 'submitted' && ya.d.receipt.mealException === 'extra' && ya.d.receipt.mealNote === 'Doctor asked to meet over dinner' && ya.d.receipt.batchLateAt === null, JSON.stringify(ya.d));
  const found = (await call(U.ana, 'GET', '/receipts?q=Doctor%20asked&pageSize=50')).d.items;
  ok('it can be found by the reason', found.some((x) => x.id === a2.id));
  const csv = await (await fetch(`${B}/receipts/export?format=csv&q=${encodeURIComponent(word)}`, { headers: H(U.ana, false) })).text();
  ok('the export says so', csv.split('\n')[0].includes('Meal accepted') && csv.split('\n').find((l) => l.includes(a2.refNo))?.includes('Extra meal'));

  console.log('\nA late one');
  // The batch takes dates from the day it was opened: moved back, so that only the meal rule stands in the way.
  sql(`UPDATE batch SET openedOn='${daysAgo(8)}' WHERE id=${(await mine('ana')).id}`);
  const late = await draft('ana', 'Yesterday lunch', 'meal_personal', daysAgo(1));
  const sl = await send('ana', late);
  ok('yesterday’s meal is refused as late', sl.s === 409 && err(sl) === 'MEAL_RULE' && /on the day of the meal/.test(msg(sl)), JSON.stringify(sl.d));
  const ql = (await ask('ana', late, 'No signal in the province')).d.receipt.lateRequest;
  ok('asked about as a late meal only', ql?.kinds.join() === 'meal_late', JSON.stringify(ql));
  // Asked yesterday, answered today: still only late by what it was when asked.
  const al = await accept(late, ql.id);
  ok('accepted as Late meal', al.s === 200 && al.d.receipt.mealException === 'late' && al.d.receipt.batchLateAt === null, JSON.stringify(al.d));
  await act('ana', late, 'withdraw');
  ok('withdrawn and sent again, it is still accepted as late', (await send('ana', late)).s === 200);
  await act('ana', late, 'withdraw');
  const other = await draft('ana', 'Yesterday instead', 'meal_personal', daysAgo(1));
  const qo = (await ask('ana', other, 'Sent this one meanwhile')).d.receipt.lateRequest;
  await accept(other, qo.id);
  ok('but not beside another accepted for that day meanwhile', err(await send('ana', late)) === 'MEAL_RULE');
  await act('ana', other, 'withdraw');
  await call(U.ana, 'DELETE', `/receipts/${other.id}`);
  ok('and goes again once the day is free', (await send('ana', late)).s === 200);
  const lateTwo = await draft('ana', 'Yesterday merienda', 'meal_personal', daysAgo(1));
  const both = (await ask('ana', lateTwo, 'Both were with doctors')).d.receipt.lateRequest;
  ok('late and second are said together', both?.kinds.join() === 'meal_late,meal_second', JSON.stringify(both));
  const no = await call(U.manager, 'POST', `/receipts/${lateTwo.id}/late-request/reject`, { requestId: both.id, note: 'Only one of them was agreed' });
  ok('the admin can say no, and the reason is kept', no.s === 200 && (await get('ana', lateTwo)).lateRequest.decisionNote === 'Only one of them was agreed');
  await call(U.ana, 'DELETE', `/receipts/${lateTwo.id}`);

  const asOld = await draft('ana', 'Asked then answered later', 'meal_personal', daysAgo(2));
  await set({ mealLateDays: 0 });
  const qa = (await ask('ana', asOld, 'Answered days later')).d.receipt.lateRequest;
  sql(`UPDATE batchrequest SET createdAt = DATE_SUB(createdAt, INTERVAL 2 DAY) WHERE id=${qa.id}`);
  const aa = await accept(asOld, qa.id);
  ok('a request made on the day itself is not marked late by a slow answer', aa.s === 200 && aa.d.receipt.mealException === null, JSON.stringify(aa.d?.receipt?.mealException ?? aa.d));

  console.log('\nTwo sends at once');
  await set({ mealLateDays: 7 });
  for (const n of [3, 4, 5, 6]) {
    const x = await draft('ana', `Twin A ${n}`, 'meal_personal', daysAgo(n));
    const y = await draft('ana', `Twin B ${n}`, 'representation_meal', daysAgo(n));
    const [vx, vy] = [(await get('ana', x)).version, (await get('ana', y)).version];
    const res = await Promise.all([call(U.ana, 'POST', `/receipts/${x.id}/submit`, { version: vx }), call(U.ana, 'POST', `/receipts/${y.id}/submit`, { version: vy })]);
    ok(`only one of two sent together goes (${n} days back)`, res.map((r) => r.s).sort().join() === '200,409' && res.find((r) => r.s === 409).d.error.code === 'MEAL_RULE', JSON.stringify(res.map((r) => [r.s, r.d?.error])));
    await call(U.ana, 'DELETE', `/receipts/${res[0].s === 409 ? x.id : y.id}`);
  }
  await set({});

  console.log('\nReturned, withdrawn and turned down');
  await seeFiles('liza', a1);
  ok('the Checker returns the first one', (await act('liza', a1, 'return', 'Add the address')).s === 200);
  const a3 = await draft('ana', 'Third meal', 'meal_personal');
  ok('while returned it still holds the day', err(await send('ana', a3)) === 'MEAL_RULE');
  await edit('ana', a1, { amount: 155 });
  ok('and goes back without asking, even with another amount', (await send('ana', a1)).s === 200);
  await act('liza', a1, 'return', 'Once more');
  // As if it was first sent two days ago and fixed today.
  sql(`UPDATE receipt SET receiptDate='${daysAgo(7)}', mealSlotDate='${daysAgo(7)}', firstSentOn='${daysAgo(7)}' WHERE id=${a1.id}`);
  ok('fixing it days later does not make it late', (await send('ana', a1)).s === 200);
  await act('liza', a1, 'return', 'And again');
  await edit('ana', a1, { receiptDate: today() });
  ok('changing its date puts it under the rule again: today is free, since the extra one holds no place', (await get('ana', a1)).meal.blocked === false);
  ok('so it is sent', (await send('ana', a1)).s === 200);
  ok('withdrawing gives the place up', (await act('ana', a1, 'withdraw')).s === 200 && (await check('ana', 'meal_personal', today(), a3.id)).blocked === false);
  ok('so another can be sent', (await send('ana', a3)).s === 200);
  const again = await send('ana', a1);
  ok('and the withdrawn one cannot come back beside it', err(again) === 'MEAL_RULE' && msg(again).includes(a3.refNo), JSON.stringify(again.d));
  await seeFiles('liza', a3);
  await act('liza', a3, 'check');
  await seeFiles('paolo', a3);
  ok('a disapproved one gives the place up', (await act('paolo', a3, 'disapprove', 'Not a business meal')).s === 200);
  ok('and the withdrawn one is sent again', (await send('ana', a1)).s === 200);

  console.log('\nA date after today');
  const next = new Date(Date.now() + 86_400_000);
  const tomorrow = new Date(next.getTime() - next.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  const fut = await call(U.ana, 'POST', '/receipts', { payee: `Tomorrow ${tag}`, receiptDate: tomorrow, amount: 10, ...F, classification: 'meal_personal' });
  if (fut.s === 201) {
    const f = new FormData();
    f.append('files', new Blob([Buffer.concat([PNG, Buffer.from('tomorrow' + tag)])], { type: 'image/png' }), 'receipt.png');
    await fetch(`${B}/receipts/${fut.d.receipt.id}/evidence`, { method: 'POST', headers: H(U.ana, false), body: f });
    const sf = await send('ana', fut.d.receipt);
    ok('is refused with "correct the date"', err(sf) === 'MEAL_RULE' && /Correct the date/.test(msg(sf)) && !/Ask for it/.test(msg(sf)), JSON.stringify(sf.d));
    ok('and cannot be asked about', err(await ask('ana', fut.d.receipt, 'Please')) === 'MEAL_RULE');
    await call(U.ana, 'DELETE', `/receipts/${fut.d.receipt.id}`);
  } else console.log('  --   the form itself refuses tomorrow at this time of day');

  console.log('\nThe admin changes the rule');
  const p1 = await draft('ana', 'Second while on', 'meal_personal');
  ok('blocked while it is on', err(await send('ana', p1)) === 'MEAL_RULE');
  const qp = (await ask('ana', p1, 'Will not be needed')).d.receipt.lateRequest;
  await set({ mealPerDay: 0 });
  ok('0 a day turns it off', (await check('ana', 'meal_personal', today())).applies === false);
  ok('and it goes without the admin, dropping the request', (await send('ana', p1)).s === 200 && !(await call(U.manager, 'GET', '/batches/requests')).d.requests.some((x) => x.id === qp.id));
  await set({ mealPerDay: 5 });
  ok('5 a day lets more through', (await send('ana', await draft('ana', 'Fifth', 'meal_personal'))).s === 200);
  await set({ mealClassifications: 'parking' });
  ok('other classifications can be the ones that count', (await check('ana', 'parking', today())).applies === true && (await check('ana', 'meal_personal', today())).applies === false);
  await set({});
  const audit = (await call(U.manager, 'GET', '/audit?pageSize=20')).d;
  ok('the changes are in the audit log', JSON.stringify(audit).includes('Meal receipts allowed per day'));

  console.log('\nClosing a batch');
  const c1 = await draft('ana', 'Left over', 'meal_personal');
  sql(`UPDATE batch SET openedOn='${today()}' WHERE id=${(await mine('ana')).id}`);
  const b = await mine('ana');
  const cl = await call(U.ana, 'POST', `/batches/${b.id}/close`, {});
  ok('an unsent meal that cannot go is named, with the way out', err(cl) === 'DRAFTS_WAITING' && msg(cl).includes(c1.refNo) && /can be asked about/.test(msg(cl)), JSON.stringify(cl.d));
  await ask('ana', c1, 'Please include it');
  const cl2 = await call(U.ana, 'POST', `/batches/${b.id}/close`, {});
  ok('once asked about, closing only warns about the waiting request', err(cl2) === 'REQUESTS_WAITING', JSON.stringify(cl2.d));
  ok('and can go ahead', (await call(U.ana, 'POST', `/batches/${b.id}/close`, { cancelRequests: true })).s === 200 && (await get('ana', c1)).lateRequest === null);

  console.log('\nAn import by an admin');
  const place = 'Makati Medical Center';
  const csvIn = `vendor,invoice_date,gross_amount,bir_invoice,vendor_address,reason_for_spending,classification,charge_location,encoder_email\nImported meal ${tag},${today()},99,no,Cebu,Team lunch,meal - personal,${place},ana.reyes@example.com\n`;
  const form = new FormData();
  form.append('file', new Blob([csvIn], { type: 'text/csv' }), 'meals.csv');
  const prev = await (await fetch(`${B}/imports`, { method: 'POST', headers: H(U.admin, false), body: form })).json();
  const jobId = prev.job?.id ?? prev.id ?? prev.jobId;
  const conf = await call(U.admin, 'POST', `/imports/${jobId}/confirm`, {});
  ok('the admin can import a meal for today', conf.s === 200 && conf.d.created === 1, JSON.stringify([prev, conf.d]));
  const imported = (await call(U.ana, 'GET', `/receipts?q=${encodeURIComponent('Imported meal ' + word)}`)).d.items[0];
  if (imported) {
    const f = new FormData();
    f.append('files', new Blob([Buffer.concat([PNG, Buffer.from('imported' + tag)])], { type: 'image/png' }), 'receipt.png');
    await fetch(`${B}/receipts/${imported.id}/evidence`, { method: 'POST', headers: H(U.ana, false), body: f });
    const si = await send('ana', imported);
    ok('and the Med Ref sends it although the day is taken', si.s === 200, JSON.stringify(si.d));
  }

  console.log('\nIn the browser');
  browser = await chromium.launch({ channel: 'chrome' });
  const pages = [];
  const open = async (email, size = { width: 1280, height: 820 }, scheme = 'light') => {
    const ctx = await browser.newContext({ viewport: size, colorScheme: scheme, baseURL: process.env.WEB ?? 'http://localhost:5173' });
    const page = await ctx.newPage();
    page.errors = [];
    page.on('pageerror', (e) => page.errors.push(String(e)));
    page.on('console', (m) => m.type() === 'error' && !/401|403|404|409/.test(m.text()) && page.errors.push(m.text()));
    await page.goto('/');
    await page.fill('input[type=email]', email);
    await page.fill('input[type=password]', 'Reimsys#2026');
    await page.click('button[type=submit]');
    await page.waitForSelector('.shell');
    pages.push({ email, page });
    return page;
  };
  const shot = (page, name) => page.screenshot({ path: path.join(OUT, name + '.png'), fullPage: true });
  const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  const sees = (page, selector, timeout = 15_000) => page.locator(selector).first().waitFor({ timeout }).then(() => true, () => false);
  const photo = path.join(OUT, `meal-${Date.now()}.png`);
  fs.writeFileSync(photo, Buffer.concat([PNG, Buffer.from(String(Date.now()))]));
  /** Fills a new receipt up to the classification question, with the meal chosen. */
  const toClassification = async (page, payee) => {
    await page.goto('/receipts/new');
    await pastCode(page);
    await page.getByRole('radio', { name: /^No/ }).first().click();
    await page.click('button:has-text("Next")');
    await page.getByLabel('Vendor complete name').fill(payee);
    await page.getByLabel('Vendor complete address').fill('Test Street, Test City');
    await page.getByLabel(/Amount paid to vendor/).fill('210');
    await page.click('button:has-text("Next")');
    await page.getByLabel('Specific reason for spending').fill('Meal with the doctor');
    await chooseCharge(page);
    await page.getByRole('radio', { name: 'Meal - Personal' }).click();
  };

  await closeBatch(U, 'mark');
  await call(U.mark, 'POST', '/batches', {});
  const mark = await open('mark.dc@example.com', { width: 390, height: 780 });
  await toClassification(mark, `Phone meal ${word}`);
  ok('choosing a meal on a day already taken says so at once', await sees(mark, '[data-testid=meal-warning]') && (await mark.locator('[data-testid=meal-warning]').innerText()).includes(m1.refNo));
  ok('no sideways scroll on a phone', await noSideScroll(mark));
  await shot(mark, 'phone-form-warning');
  await mark.getByRole('radio', { name: /^Fuel/ }).first().click();
  ok('and says nothing once it is not a meal', (await mark.locator('[data-testid=meal-warning], [data-testid=meal-rule]').count()) === 0);
  await mark.getByRole('radio', { name: 'Representation - Meal' }).click();
  await mark.click('button:has-text("Next")');
  await mark.waitForSelector('.drop');
  await mark.setInputFiles('input[type=file][multiple]', photo);
  ok('the last step warns again, and the button says to save and then ask', await sees(mark, '[data-testid=meal-warning]') && await mark.locator('button:has-text("Save, then ask to accept it")').isVisible());
  await shot(mark, 'phone-form-review');
  await mark.click('button:has-text("Save, then ask to accept it")');
  await mark.waitForURL(/\/receipts\/\d+$/, { timeout: 15_000 });
  const phoneId = Number(mark.url().match(/(\d+)$/)[1]);
  ok('it is saved, not sent', (await get('mark', { id: phoneId })).status === 'draft');
  ok('its page explains, with "Ask to accept it" and no Submit', await sees(mark, '[data-testid=meal-blocked]') && await sees(mark, '[data-testid=ask-accept]') && (await mark.locator('.actionbar button:has-text("Submit for checking")').count()) === 0 && (await mark.locator('[data-testid=date-blocked]').count()) === 0);
  ok('no sideways scroll there either', await noSideScroll(mark));
  await shot(mark, 'phone-blocked-receipt');
  await mark.click('[data-testid=ask-accept]');
  ok('the question is about a meal receipt', /this meal receipt/.test(await mark.locator('.modal').innerText()));
  await mark.fill('.modal textarea', 'Second visit ran over lunch');
  await mark.click('.modal button:has-text("Send request")');
  ok('then it waits for an admin', await sees(mark, '[data-testid=request-pending]') && /second meal of the day/.test(await mark.locator('[data-testid=request-pending]').innerText()));

  const boss = await open('manager@example.com');
  ok('the admin’s dashboard says a request is waiting', await sees(boss, '[data-testid=requests-callout]'));
  await boss.goto('/batches');
  ok('the list says it is a second meal', await sees(boss, `[data-testid=request-row]:has-text("Phone meal ${word}")`) && /Second meal of the day/.test(await boss.locator(`[data-testid=request-row]:has-text("Phone meal ${word}")`).innerText()));
  await shot(boss, 'admin-list');
  await boss.click(`[data-testid=request-row]:has-text("Phone meal ${word}")`);
  ok('opening it shows why, with Accept and Do not accept', await sees(boss, '[data-testid=answer-request]') && (await boss.locator('[data-testid=answer-meal]').innerText()).includes(m1.refNo) && await boss.locator('[data-testid=accept-request]').isVisible());
  await shot(boss, 'admin-answer');
  await boss.click('[data-testid=accept-request]');
  ok('accepted: marked Extra meal on its page', await sees(boss, '[data-testid=meal-pill]') && /Extra meal/.test(await boss.locator('[data-testid=meal-pill]').innerText()));
  await shot(boss, 'accepted');
  const mb = (await get('mark', { id: phoneId })).batch;
  await boss.goto(`/batches/${mb.id}`);
  ok('and on the batch page', await sees(boss, '.bat-tags .pill.late:has-text("Extra meal")'));
  await shot(boss, 'batch-page');

  await set({ mealPerDay: 5 });
  await toClassification(mark, `Allowed meal ${word}`);
  ok('while there is room, the rule is just said', await sees(mark, '[data-testid=meal-rule]') && /5 a day/.test(await mark.locator('[data-testid=meal-rule]').innerText()) && (await mark.locator('[data-testid=meal-warning]').count()) === 0);
  await toLastStep(mark);
  await mark.setInputFiles('input[type=file][multiple]', photo);
  await mark.click('button:has-text("Submit for checking")');
  await mark.waitForURL(/\/receipts\/\d+$/, { timeout: 15_000 });
  ok('and it is sent', await sees(mark, '.dh .pill:has-text("Submitted")'));
  await set({});

  console.log('\nThe admin’s settings');
  const adm = await open('admin@example.com');
  await adm.goto('/access');
  await adm.getByRole('tab', { name: 'Settings' }).click();
  await adm.getByRole('group', { name: 'Classifications that count as a meal' }).waitFor();
  const chips = adm.getByRole('group', { name: 'Classifications that count as a meal' });
  ok('the two meal classifications are ticked', (await chips.locator('input:checked').count()) === 2);
  await shot(adm, 'settings');
  await chips.locator('label:has-text("Representation - Recreation")').click();
  await adm.getByLabel('Meal receipts allowed per day').fill('2');
  await adm.click('button:has-text("Save settings")');
  await adm.locator('.toast:has-text("Settings saved")').first().waitFor();
  const saved = (await call(U.admin, 'GET', '/app-settings')).d.settings;
  ok('ticks and numbers are saved', saved.mealPerDay === 2 && saved.mealClassifications === 'meal_personal,representation_meal,representation_recreation', JSON.stringify([saved.mealPerDay, saved.mealClassifications]));
  await adm.getByLabel('Meal receipts allowed per day').fill('');
  ok('an emptied box cannot be saved', await adm.locator('button:has-text("Save settings")').isDisabled());
  for (const name of ['Meal - Personal', 'Representation - Meal', 'Representation - Recreation']) await chips.locator(`label:has-text("${name}")`).first().click();
  ok('nor can no tick at all', await sees(adm, 'text=Tick at least one classification.'));
  await adm.setViewportSize({ width: 390, height: 780 });
  ok('settings fit a phone', await noSideScroll(adm));
  await shot(adm, 'phone-settings');
  await set({});

  await mark.goto('/help');
  ok('Help says the rule', await sees(mark, 'text=Meal receipts: one a day, sent on the day of the meal.'));

  const errors = pages.flatMap((p) => p.page.errors.map((e) => `${p.email}: ${e}`));
  ok('no errors in the browser', errors.length === 0, errors.join('\n'));
} catch (e) {
  ok('the check ran to the end', false, e.stack ?? String(e));
} finally {
  await set({}).catch(() => undefined);
  if (browser) await browser.close();
  // So that other checks on this database find today free again, with no drafts or open batches left over.
  sql(`UPDATE receipt SET classification='fuel', mealSlotDate=NULL WHERE payee LIKE '%${tag}%'`);
  try {
    for (const who of ['ana', 'mark']) {
      const left = (await call(U[who], 'GET', '/receipts?status=draft&pageSize=100')).d.items.filter((x) => x.payee.includes(word));
      for (const d of left) await call(U[who], 'DELETE', `/receipts/${d.id}`);
      await closeBatch(U, who);
    }
  } catch (e) { ok('it tidies up after itself', false, String(e)); }
}
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
