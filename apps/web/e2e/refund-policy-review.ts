import { expect, type APIResponse, type Page } from '@playwright/test';
import type { RefundPolicySettings } from '@erp/contracts';

interface Reviewer {
  page: Page;
  base: string;
  api(path: string, method?: string, data?: object): Promise<APIResponse>;
}

export async function exerciseRefundPolicy(
  maker: Reviewer,
  checker: Reviewer,
  effective: string,
  verifyPending: () => Promise<void>,
) {
  const apiPath = 'accounting/configuration/refund-policy';
  const open = async (actor: Reviewer) => {
    await actor.page.goto(actor.base + '/settings#refund-posting-policy');
    return actor.page.locator('#refund-posting-policy');
  };
  const form = await open(maker);
  await expect(form.getByText('No effective refund posting policy')).toBeVisible();
  await form.getByLabel('Effective date', { exact: true }).fill(effective);
  await form.getByLabel('Refund tax treatment').selectOption('no_separate_tax_adjustment');
  const initial = (await (await maker.api(apiPath)).json()) as RefundPolicySettings;
  const account = initial.accounts.find((item) => item.eligible && item.label.startsWith('4111 '));
  if (!account) throw new Error('The synthetic sales income account is missing or ineligible.');
  for (const field of ['Agency fee income account', 'Airline penalty recovery account']) {
    const control = form.getByLabel(field);
    await expect(control).toBeVisible();
    await control.selectOption(account.id);
  }
  await form.getByLabel('Policy evidence reference').fill('SYN-FIN-REFUND-01');
  await form
    .getByLabel('Reason for change')
    .fill('Synthetic refund recognition and account review');
  await form.getByRole('button', { name: 'Submit refund policy' }).click();
  await expect(form.getByText(/Awaiting independent approval/)).toBeVisible();
  const result = await maker.api(apiPath);
  expect(result.ok()).toBe(true);
  const pending = (await result.json()) as RefundPolicySettings;
  const item = pending.versions.find((v) => v.status === 'pending_approval');
  expect(item?.from).toBe(effective);
  if (!item) throw new Error('Missing pending refund policy');
  const approval = {
    policyVersionId: item.id,
    expectedVersion: pending.version,
    professionalApprovalRef: 'SYN-FIN-SIGNOFF-01',
  };
  expect((await maker.api(apiPath + '/approve', 'POST', approval)).status()).toBe(403);
  expect(
    (
      await checker.api(apiPath + '/approve', 'POST', {
        ...approval,
        expectedVersion: pending.version + 1,
      })
    ).status(),
  ).toBe(409);
  // A second browser session must review the same immutable submission before approval.
  await verifyPending();
  const review = await open(checker);
  await expect(review.getByText('SYN-FIN-REFUND-01', { exact: true })).toBeVisible();
  await review.getByLabel('Finance sign-off reference').fill(approval.professionalApprovalRef);
  await review.getByRole('button', { name: 'Approve refund policy' }).click();
  await expect(review.getByText(/Effective policy · version/)).toBeVisible();
  await expect(review.getByText(approval.professionalApprovalRef, { exact: true })).toBeVisible();
  const approved = (await (await maker.api(apiPath)).json()) as RefundPolicySettings;
  expect(approved.versions.find((v) => v.id === item.id)).toMatchObject({
    status: 'approved',
    from: effective,
    terms: item.terms,
    approvalRef: approval.professionalApprovalRef,
  });
  expect((await checker.api(apiPath + '/approve', 'POST', approval)).status()).toBe(409);
  return { version: item.number, effective, mappings: item.terms, independentApproval: true };
}
