import { expect, type Locator } from '@playwright/test';

export async function openChoices(locator: Locator) {
  const field = locator.and(locator.page().locator('input, select'));
  if ((await field.getAttribute('aria-expanded')) !== 'true') await field.click();
  await expect(field).toHaveAttribute('aria-expanded', 'true');
  const controls = await field.getAttribute('aria-controls');
  if (!controls) throw new Error('Searchable field has no listbox');
  return field.page().locator('[id=' + JSON.stringify(controls) + ']');
}

export async function chooseOption(
  locator: Locator,
  choice: string | { label: string } | { index: number },
  search?: string,
) {
  const field = locator.and(locator.page().locator('input, select'));
  if (await field.evaluate((element) => element instanceof HTMLSelectElement)) {
    await field.selectOption(choice);
    return;
  }
  if (choice === '' && (await field.getAttribute('data-selected-value')) === '') return;
  const list = await openChoices(field);
  if (search !== undefined) await field.fill(search);
  if (typeof choice === 'string') {
    await list.locator('[data-value=' + JSON.stringify(choice) + ']').click();
  } else if ('index' in choice) {
    await list
      .getByRole('option')
      .nth(Math.max(0, choice.index - 1))
      .click();
  } else {
    await list.getByRole('option', { name: choice.label }).click();
  }
}
