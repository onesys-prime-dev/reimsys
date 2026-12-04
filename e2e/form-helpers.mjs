// Shared by the browser tests: drive the reimbursement form wizard.

/** A new form opens on the reimbursement code ("New" is already chosen): go on to the first question about the invoice. */
export async function pastCode(page) {
  await page.waitForSelector('.steph:has-text("Reimbursement code")');
  await page.click('.card button:has-text("Next")');
  await page.waitForSelector('.steph:has-text("Reimbursement details")');
}

/** Walks the shortest valid path (no BIR invoice) and stops on the last step, "Proof and review". Start on /receipts/new. */
export async function fillQuickForm(page, { payee, amount = '100', date, description } = {}) {
  await pastCode(page);
  await page.getByRole('radio', { name: /^No/ }).first().click();
  await page.click('button:has-text("Next")');
  if (date) await page.locator('.card input[type=date]').fill(date);
  await page.getByLabel('Vendor complete name').fill(payee);
  await page.getByLabel('Vendor complete address').fill('Test Street, Test City');
  await page.getByLabel(/Amount paid to vendor/).fill(String(amount));
  await page.click('button:has-text("Next")');
  await page.getByLabel('Specific reason for spending').fill('Test receipt'); await chooseCharge(page);
  await page.getByRole('radio', { name: /^Fuel/ }).first().click();
  await page.click('button:has-text("Next")');
  await page.waitForSelector('.drop');
  if (description) await page.getByLabel(/Description/).fill(description);
  await completeLastPage(page);
}

/** The reason-for-spending page also asks where to charge. */
export async function chooseCharge(page) {
  const hospital = page.getByRole('combobox', { name: 'Hospital or company' });
  await hospital.click();
  await page.getByRole('listbox', { name: 'Hospital or company' }).getByRole('option').first().click();
  const doctor = page.getByRole('combobox', { name: 'Doctor' });
  if (await doctor.count()) { await doctor.click(); await page.getByRole('listbox', { name: 'Doctor' }).getByRole('option').first().click(); }
}

/** The last page needs nothing more than the evidence (where to charge is on the reason-for-spending page). */
export async function completeLastPage(page) {}

/** From an edit screen, press Next until the last step. */
export async function toLastStep(page) {
  for (let i = 0; i < 10 && !(await page.locator('.drop').count()); i++) await page.click('button:has-text("Next")');
  await page.waitForSelector('.drop');
  // An edited receipt asks for the review again.
}

/** Makes sure the signed-in Med Ref has an open batch, so Submit goes straight through. (The "Open a new batch?" question has its own check in batch-ui.) */
export async function ensureBatch(page) {
  const opened = await page.evaluate(async () => {
    const mine = await (await fetch('/api/batches/mine')).json();
    if (mine.open) return false;
    await fetch('/api/batches', { method: 'POST', headers: { 'x-requested-with': 'reimsys', 'content-type': 'application/json' }, body: '{}' });
    return true;
  });
  if (opened) { await page.reload(); await page.waitForSelector('.shell'); }
}
