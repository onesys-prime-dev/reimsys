// The searchable batch dropdown, for the browser tests. `scope` narrows it, for example to '.modal'.
export const batchField = '[data-testid=batch-select]';
export const batchValue = (page, scope = '') => page.locator(`${scope} ${batchField}`).getAttribute('data-value');
export async function chooseBatch(page, id, scope = '') {
  await page.click(`${scope} ${batchField}:not([disabled])`);
  await page.click(`${scope} [role=option][data-value="${id}"]`);
}
