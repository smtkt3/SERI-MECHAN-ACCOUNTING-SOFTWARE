# Malaysian Tax, Statutory & Regulatory Compliance Architecture

> **Compliance Disclaimer:** This document defines software architecture and compliance controls for Malaysian operations. It is **NOT** certified tax, legal, or payroll advice. Zero statutory tax rates, exemption interpretations, or payroll contribution tables are hardcoded in Phase 01. All effective-dated statutory rules require validation by a licensed Malaysian tax agent, qualified accountant, and payroll specialist before live activation.

---

## 1. Authoritative Malaysian Regulatory Scope (Blueprint V2 p. 73 References)

| Ref               | Domain                                                                         | Authority                                                        | Architectural Impact                                            |
| ----------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------- | --------------------------------------------------------------- |
| **S1 / S1a / S2** | e-Invoice (MyInvois & Tourism FAQ)                                             | Inland Revenue Board of Malaysia (LHDN)                          | Module 22 (Tax), Module 09 (Travel), Module 28 (Integrations)   |
| **S3 / S4**       | IATA BSP & BSPlink Settlement                                                  | International Air Transport Association (IATA)                   | Module 10 (Airline Finance), Module 14 (Reconciliation)         |
| **S5**            | Employees Provident Fund (EPF / KWSP)                                          | Kumpulan Wang Simpanan Pekerja (KWSP)                            | Module 17 (Payroll & HR)                                        |
| **S6**            | Social Security & Employment Insurance (SOCSO / EIS)                           | Pertubuhan Keselamatan Sosial (PERKESO)                          | Module 17 (Payroll & HR)                                        |
| **S7**            | Monthly Tax Deduction (PCB / MTD), EA, Form E, CP8D, Corporate Tax, CP204, WHT | LHDN                                                             | Module 17 (Payroll) & Module 22 (Tax)                           |
| **S8**            | Service Tax (SST) & SST-02                                                     | Royal Malaysian Customs Department (RMCD / MySST)                | Module 22 (Tax), Module 11 (AR), Module 12 (AP)                 |
| **S9**            | Accounting Record Keeping & 7-Year Retention                                   | Companies Commission of Malaysia (SSM) — Companies Act 2016 s245 | Module 26 (Audit), Module 27 (Documents)                        |
| **S10**           | Personal Data Protection (PDPA 2010 & Amendments)                              | Personal Data Protection Department (JPDP)                       | All Modules, Security & Observability                           |
| **HRD**           | Human Resources Development Fund Levy                                          | HRD Corp (PSMB Act 2001)                                         | Module 17 (Payroll & HR) — applicable based on headcount/sector |

---

## 2. LHDN MyInvois e-Invoice Architecture

1. **Contractual Issuer Responsibility (Tourism Guidance):**
   - Every travel transaction captures its contractual role (`PRINCIPAL` vs `INTERMEDIARY_AGENT`) and logs the rule decision.
   - Where the agency acts as **Principal**, the agency issues the buyer e-Invoice.
   - Where the agency acts as **Intermediary** for flight tickets, the airline issues the flight ticket e-Invoice (and relevant self-billed commission e-Invoice where applicable); the agency assesses its own agency/service fees and mixed tour packages separately.
2. **Prohibition on Consolidated Flight e-Invoices:**
   - Under LHDN Tourism Industry FAQ guidance, **flight tickets and flight-inclusive packages MUST NOT be consolidated** into monthly consolidated e-Invoices. Module 22 enforces a hard configuration gate blocking consolidation for flight-tagged line items (configurable by effective date if LHDN guidelines change).
3. **Supported Document Types:**
   - Individual e-Invoice, Consolidated e-Invoice (eligible non-flight retail supplies only), Self-Billed e-Invoice (e.g., foreign supplier services or applicable agent commissions), Credit Note, Debit Note, Refund Note.
4. **Submission & Validation Lifecycle (Sandbox-First):**
   - Queued asynchronously via `apps/worker` (`einvoice-submissions` queue) respecting MyInvois API rate limits.
   - Persist `payload_sha256`, `submission_uid`, `document_uuid`, `long_id`, validation link, timestamps, and final state.
   - **Critical Control:** API acceptance (`202 Accepted`) != `VALIDATED`. Workers poll until terminal state (`VALIDATED` / `INVALID` / `CANCELLED`).
   - **Ledger Independence:** A rejected or failed MyInvois submission **NEVER** deletes or silently mutates a posted GL journal. Discrepancies appear in the monthly MyInvois-to-GL Reconciliation report (Report 078).
5. **Deposits:** Refundable security deposits vs non-refundable deposits are tagged and evaluated separately for e-Invoice trigger eligibility per current LHDN guidelines.

---

## 3. Service Tax (SST), Corporate Tax & Withholding Tax

- **No Blanket Tax Rate:** Travel products (international flights, domestic flights, outbound tours, inbound packages, hotel bookings, visa facilitation, agency service fees, imported digital/GDS services) have distinct Malaysian SST treatments and exemptions.
- **Effective-Dated Tax Engine:** Every tax code stores `effective_from`, `effective_to`, `rate` (`NUMERIC(10,6)`), `supply_type`, `tax_point_rule` (invoice vs payment basis as legally applicable), and `sst_return_box_mapping`.
- **Revenue Separation:** Collected SST posts strictly to an SST Payable liability account, never to revenue.
- **Corporate Tax & CP204:** Supports non-deductible expense flagging at posting time, parallel Tax Capital Allowance schedules (distinct from accounting depreciation), CP204 monthly instalment tracking, and current/deferred tax provision journals.
- **Withholding Tax (WHT):** Flags foreign supplier payments (overseas hotels, GDS/software subscriptions, foreign agents/royalties/technical fees) for tax-adviser WHT review and remittance tracking.

---

## 4. Malaysian Statutory Payroll Governance

- **Effective-Dated Rule Tables:** EPF (KWSP), SOCSO (PERKESO), EIS (SIP), PCB (MTD), and HRD Corp rules are stored as versioned, effective-dated rule tables verified against official authority calculators before activating a payroll period.
- **Employee Eligibility Attributes:** Captures nationality/residency, age bracket (e.g., <60 vs >=60), employment category, tax residency, marital/child relief profiles, and foreign-worker statutory applicability.
- **Immutability & Separation:**
  - Approved payroll runs are immutable; corrections use linked off-cycle or next-period adjustment runs.
  - Employee statutory deductions are tracked separately from employer statutory expenses and liabilities.
  - Submission filing state and bank payment settlement state are tracked independently per statutory agency, storing official reference numbers and payment receipts.
- **Annual Statutory Outputs:** Reconciled working data for **EA Forms (CP8A)**, **Form E**, and **CP8D** tied back to approved monthly payroll runs and GL remuneration accounts.

---

## 5. Statutory Record Retention & PDPA Controls

- **Companies Act 2016 s245:** Retain accounting records, journals, subledgers, financial statements, tax filings, and supporting documents for **at least 7 years** from the completion of the transactions or operations to which they relate.
- **Legal Holds:** Any entity/period/document flagged with `legal_hold = true` overrides automated retention expiry and blocks deletion.
- **PDPA (Personal Data Protection Act 2010 & 2024 Amendments):**
  - Minimise passenger personal data stored in the accounting ERP (store ticket/booking references rather than unnecessary full passport copies unless legally required for visa/audit evidence, and encrypt/restrict access when stored).
  - Never log NRIC, passport numbers, personal bank accounts, or employee salaries in Pino logs or OpenTelemetry spans.
  - Confirm Data Protection Officer (DPO) obligations, cross-border transfer compliance (e.g., Supabase Singapore region + Data Processing Agreement), and mandatory breach notification procedures with Malaysian legal counsel before production cutover.
