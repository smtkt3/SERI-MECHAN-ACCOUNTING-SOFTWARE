# Seri AI localhost review

Use the installed MY and BD trial workspaces. No hosted application or remote database is required for country reporting. The desktop Super Admin console keeps its existing identity and subscriber service. Use the isolated operator fixture to test changes without signing in to that service.

## Review the assistant

1. Open staff chat and choose **Seri AI**. Select **Tickets today**. Follow the source link and check the date, account scope and currency.
2. Ask "and yesterday?" and confirm the suggested report. Try "berapa tiket dijual hari ini", "ক্রেতা কয়জন" and "cash on hand please". Fuzzy suggestions require a click before opening a country report.
3. Choose **Financial overview**. Check today's collections, balances as of today and past-due customer and supplier amounts. Undated items are excluded from the past-due calculation. Restricted cash must never appear as zero.
4. Compare the current month with the prior month. Short months use equal elapsed day counts. Expand **Daily gross sales** and focus or click a bar. A forecast needs at least seven completed days and one sale. The estimates use the full period average and the last seven days. Both use posted ticket sales before refunds.
5. Review **Needs attention** and **Assistant settings**. Switch companies or branches. Recent questions and results must clear. Only the three display preferences persist on this device, separately from in-app reminder settings.
6. On Super Admin, open **Seri AI · Subscriber overview**. Check the active subscriber counts, renewal, payment and support prompts and the new-business chart when history is available. Country amounts never appear in this panel.

Seri Intent 1.0 runs in memory. It matches multilingual examples using weighted words and character trigrams with an abstention threshold. It has no network model provider, open-ended generation, SQL access, financial actions or access to staff message content. Report requests still require a live authenticated session.

## Local test email

In the desktop owner console, open **Test email delivery**. Choose 09:00 or 18:00 independently for each site, then save. MY and Admin use Kuala Lumpur time. BD uses Dhaka time. Morning summarizes yesterday. Evening summarizes today through the time of the check. Admin emails check web listeners only. An open listener does not establish database readiness.

Only the owner-approved test mailbox can receive mail. Scheduling is off initially. **Turn all off** clears all three schedules. Browser reminders remain independent. Keep Windows awake, the local services running and Internet available for Resend. The worker polls once per minute, runs only during the first 30 minutes of the selected hour and skips missed windows. It retries unavailable sources or throttling up to three attempts. It does not retry a submission whose outcome is uncertain. The last attempt for each site is visible in the owner panel. **Accepted** means Resend accepted the request. Confirm final delivery on the provider dashboard when read access is unavailable. No webhook routing changes are required.

The runner uses a protected Windows sender profile and separate read-only credentials in the current Windows user's application data directory. It needs a manual restart after Windows restarts. Use the private **Start Seri AI Briefings** launcher on this PC. Never put the protected profile, keys, provider IDs or mailbox in version control. To stop the worker, set schedules off and place a file named STOP in the local Briefings folder. Wait for the heartbeat to expire. Remove the marker before the next deliberate launch.

## Verification

Run local-brief.test.mts with Node's test runner. Run the web Vitest chat and operator suites, API guard tests and architecture tests. For the full browser rehearsal use the workspace editions chat check against the existing local profiles and the isolated operator harness. For a restore rehearsal use separate disposable containers with the updated RecoverySupport roles. The worker login and its grants are deliberately absent from normal migrations. Never provision it on a hosted service.
