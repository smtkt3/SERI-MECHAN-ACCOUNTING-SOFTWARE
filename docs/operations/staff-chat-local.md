# Staff chat on MY and BD localhost

Open the message bubble at the lower right of a signed-in company workspace. In BD, use company records. The walkthrough contains no live staff data. The Super Admin console does not join or list private conversations.

## Manual trial

1. Use two authorised staff accounts in separate browser profiles. Select the same company and branch. In User Accessibility, a custom staff profile needs **Workspace → Staff chat → View** to receive messages and **Create** to send. Existing branch assignments still apply.
2. Search by name or branch code. Open the colleague, type a draft, minimise, then reopen. The draft remains in this session. Refreshing clears unsent drafts.
3. Send a short message with Enter. Shift+Enter inserts a line break. A single tick means the server stored the message. Two ticks mean the receiving account viewed the conversation.
4. With the other user's panel minimised, check the unread count. Open the conversation, reply, then reload. Confirm both messages remain. After 50 messages, select **Earlier messages** to load older history.
5. Check access with an account from another branch and a third user in the same branch. Neither should see the private exchange. An owner can contact staff using the relevant branch conversation. A reassigned user loses access to conversations under their previous branch.
6. Open a receipt and confirm the chat panel can be minimised without affecting the form. Check print preview for the absence of chat controls.

## Scope and operation

The authenticated endpoint is `POST /api/v1/operations/chat`. The shared client refreshes approximately every two seconds when open and ten seconds when minimised, pauses in hidden tabs and backs off on connection failures. Online status expires after 50 seconds without a heartbeat. Typing indicators expire after five seconds. Notifications are in-app only. A retry of an unchanged message uses the original client ID.

The additive migration `20261222123500_staff_chat` stores messages and presence in the company database. No chat is written to ledger tables. Recovery copies taken after activation contain private chat history and should be kept private. Direct table access by the runtime role is denied.

## Groups and announcements

The Groups tab uses the same staff directory as private messages. The Edit and Create permissions for Staff chat are both needed to create a group. Members must be eligible for the selected branch. A group has a fixed audience. Create another group to change the audience. This keeps earlier conversations private. Announcement groups require role assignment permission and only the authorised creator can post. Reactions, quoted replies and the member picker for @names are available in chat. A mention inserts text. It does not send a separate notification.

Attachments are limited to one PNG, JPEG or plain text file per message and 300 KB. Only conversation participants with current access can retrieve a file. Use the accounting document workflow for evidence. Keep passwords and sensitive documents out of chat.

## Calendar and record links

Use Add to Calendar on a message to review a task, note, bill or payable account reminder. Check the title, text, due date, assignee and email schedule before saving. Calendar access and reminder rules still apply. Saving an item does not automatically send a link to the chat. Prepare the link and send it when ready. The link button in the composer is available on recognised records and reports. Recipients need access to the destination.

## Local support trial

Under [ADR-056](../architecture/decisions/ADR-056-local-support-inbox.md), MY and BD have separate local queues. Sign in to Super Admin with a verified owner or support executive account and select **Support**. Choose MY or BD. The two country connections have distinct local credentials. A signed-in auditor cannot use either inbox. No hosted connection is enabled by these changes.

1. In a country workspace choose **Support → New request**. Only send dummy details when testing. Staff can see their own cases in the active company and branch. The 50 most recently updated cases are listed.
2. In the matching country inbox, locate the request by code. Send a reply, add a separate internal note and change the status. The requester should see the reply and status only. The two inboxes refresh while open. Staff can send an update, close or reopen their request.
3. Change countries and verify that the request is absent. Super Admin receives the explicitly submitted support case only. It cannot browse private staff threads, customer records, business reports or journals through this connection.

The local support login has database CONNECT, schema USAGE and EXECUTE on the restricted function. It has no direct access to tables. The Desktop launcher reads the Windows-protected configuration. Restore tests create a non-login placeholder to preserve the grants. After a real restore, re-provision the support login for that local installation with the local enabling script, restart the console and verify the connection again. Keep recovery files and credentials out of Git.

## Seri AI

In a workspace with **Staff chat** and **Ticket reporting** access, open **Seri AI**. The assistant recognises a defined set of questions in English and Bangla. It uses the existing authorised sales report. Questions and answers are separate from staff chat. No external model, generation service or API key is involved.

- Try “How many tickets did we sell today?”, “আজ কত টিকিট বিক্রি হয়েছে?”, “Customers yesterday” and “Compare with last month”. Each answer shows its date range, company currency and links to the reports. The report link opens the month through the selected day. A daily answer uses that day's entry in the monthly chart.
- Ticket counts are posted sale lines by accounting date. Gross sales are before refunds and expenses. They do not measure profit. A direct customer is one distinct billed direct account for the range. Buying agents are counted separately. These figures do not count passengers or infer their identity from names.
- Comparisons use the same elapsed calendar days, capped at the end of the shorter month. A zero baseline has no percentage. The current day can be incomplete. Fewer tickets and lower average sale amounts prompt different review suggestions.
- **Sales forecast** estimates gross sales at month end by multiplying the average per completed calendar day by the number of days in the month. It requires seven completed days and at least one ticket. It does not account for seasonality.
- **Daily schedule** can flag a morning briefing at 09:00 and an evening briefing at 18:00 in the company time zone. The latest unread slot for the current day is indicated on return. Open the briefing to fetch fresh figures. The browser stores schedule choices and the last viewed slot separately for each user and workspace. It does not save the report, questions or answers. If browser storage is blocked, preferences are temporary.
- The Super Admin **Overview** has a separate owner-only subscriber assistant. It covers active businesses, renewals, unpaid subscriptions and console support. Its schedule uses Malaysia time and lasts while the overview is open. The preview refreshes the overview first.

These are in-app prompts and local email previews. No background email is sent and no scheduled process runs after the browser closes. Existing Calendar email settings are unchanged.

## Local checks

- Use disposable data for tests that send a message, create support cases or post sales. The country browser check in `tests/browser/workspace-editions.mjs` with `--chat-check --support-check` discards the trial support form unsent and only reads reports. It also checks responsive layout and sign-out.
- Run the sales trend and isolated branch tests separately. The branch rehearsal starts from an empty ledger. A previous sale in the same test fixture would affect cumulative receivables and payables.
- The owner test in `operations.cjs --local-assistant` and the support and auditor tests in `country-inbox.cjs` use intercepted responses on an isolated server. They do not verify a signed-in human handoff. The PostgreSQL integration tests exercise the restricted function against synthetic staff requests.
