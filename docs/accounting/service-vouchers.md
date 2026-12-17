# Custom service vouchers

## Create a voucher type

1. Open **Settings → Voucher Management** in the relevant company. Choose **Create voucher type** or a starting form for Visa Processing, Tour Package, Travel Insurance or Airport Transfer.
2. Set the service name, a unique prefix, display order and sidebar visibility. The prefix stays fixed. An invoice number such as `VISA-2026-00001` belongs to that company, type and year.
3. Add up to 30 fields. Choose which ones are required and which appear on customer copies. Review the print preview before sharing a document.
4. Use the income treatment and account mappings approved by finance. Confirm the customer receivable and income accounts. For gross sales with supplier costs, map both the expense and supplier payable. For fee income, map the pass-through payable. Map a separate tax liability if applicable. Tax is the amount for the entire line. Unit cost and selling price are multiplied by quantity.
5. Check the approval route. Published company rules take priority. Otherwise choose two eligible reviewers. Only enable email when the delivery service is configured. Reviewers can use **Finance review → Approvals**.
6. Confirm and save. An active type opens its register and appears in **Voucher** for eligible users in that company. Deactivating a type removes the shortcut. Its register is still available from Voucher Management. Posted invoices retain their original version.

## Enter and settle an invoice

- Open **Voucher → [service name] → New invoice**. Save a draft or submit it for independent approval. The submitter cannot give final approval. A rejected invoice can be edited and submitted again.
- On a posted invoice, use **Payments and credits** to collect payment, pay the supplier, issue a credit, refund the customer or record a supplier recovery. The available actions depend on the remaining balances. Include a reference and review the effect before submitting.
- Collections and recoveries support up to twelve cash or bank lines. Submit each outgoing account as a separate payment for approval. The app records the accounting entry. It does not initiate a bank transfer.
- A pending decision blocks additional settlements on the same invoice. Check the approval history before resubmitting any interrupted action.
- **Reports → Service Sales & Balances** shows posted activity for the selected dates. Due and payable include earlier activity through the end date. Use the invoice history to match individual posted journal numbers with the ledger. The ticket sales dashboard remains ticket-specific.

## Local test boundaries

Malaysia uses MYR. Bangladesh uses BDT. The Bangladesh walkthrough has a read-only Visa Processing example. Only Company records uses the Bangladesh database. Company permissions, authenticator verification and independent approval still apply. Installing the feature does not provision staff, activate email delivery, select a tax policy or issue a statutory e-invoice.

See [ADR-048](../architecture/decisions/ADR-048-local-service-vouchers.md) for the control boundaries.
