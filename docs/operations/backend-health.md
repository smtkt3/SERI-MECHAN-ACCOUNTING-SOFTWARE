# Checking backend health

Open **Developer Hub → System health** for the selected legal company. Use **Refresh status** after an incident. The panel refreshes every minute while open. Access requires company scope, security audit read and Ticketing read, draft and cost permissions. The journal sample also requires ledger read access.

## What the checks mean

- **API** uses the same dependency checks as `GET /api/v1/health/ready`. A successful `/api/v1/health/live` only proves the process responds. When readiness fails, check the dependency states before retrying anything.
- **PostgreSQL** reports probe time and whether requests are queued for the application pool at sampling time. The transaction measurements cover the scoped application transaction wrapper, including time waiting for a connection.
- **Timings and errors** cover up to 512 recent requests and 512 transactions per company in a 15-minute window on one API process. They reset on restart. The API retains at most 100 company windows. A missing sample can mean no traffic reached this process. Recent errors include validation failures and denied requests. Use the correlation ID and route template to find the corresponding logs. Keep customer details and credentials out of support messages.
- **Journal balance check** checks the latest 50 journal entries by accounting date, including line numbering and positive, equal base totals. If it flags an entry, reconcile the document and journal through the existing finance workflow. Never edit posted entries in place.
- **Reminder worker** shows the last observed claim request. Confirm delivery separately in Calendar. The panel counts missed or failed open reminders due in the previous seven days through tomorrow. A large date range can produce partial results. The worker readiness check also detects stale polling and repeated delivery failures.
- **Sabre** shows integration configuration. Confirm individual notifications and imports in the sections below it.

## Receipt and calendar operations

For a direct sale with a payment, the sale and collection must both post in one transaction. A `TICKET_COLLECTION_NOT_ENABLED` error means the configured posting policy lacks collection authority. Check the company's configuration before trying again. If the connection drops during submission, recover the original operation by its ID before starting another. Review the receipt, collected amount, balance and Cash Book together.

Receipt history omits the expensive print snapshot during normal browsing. Printing rechecks the snapshot across pages and offers continuation after 1,000 rows. Restart from the first batch if the register changes.

Each selected Calendar reminder is scheduled at 09:00 Malaysia time, 1, 2, 3 or 7 days before the item is due. The worker uses the assigned staff member's account email. It can recover later on the scheduled day and closes that reminder's send window at midnight. The item shows the result for each selected reminder. Existing enabled reminders keep the one-day schedule. Local capture writes email files only.

## Verifying a change

Use an isolated synthetic restore with no running worker for `tests/performance/calendar-reliability.sql`. The script checks the cutoff and closed windows, and after 09:00 checks same-day claims and duplicate acknowledgements. It rolls back its fixtures. For read timings, compare `tests/performance/report-read-efficiency.sql` on identical populated snapshots, discard the cold run and compare five warm runs under similar load. Include the number of receipts and the date range with any results.
