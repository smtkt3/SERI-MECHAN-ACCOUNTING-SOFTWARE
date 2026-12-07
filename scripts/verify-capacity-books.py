"""Replay the disposable Debugging 09 ledger and dated allocations from exported JSON."""
import json
import sys
from collections import Counter, defaultdict
from decimal import Decimal, getcontext
from pathlib import Path

getcontext().prec = 80


def require(valid, message):
    if not valid:
        raise ValueError(message)


def load(folder, name):
    return json.loads((folder / name).read_text(encoding="utf-8"))


def unique(rows, keys):
    indexed = {tuple(row[key] for key in keys): row for row in rows}
    require(len(indexed) == len(rows), "Duplicate " + "/".join(keys))
    return indexed


def replay(folder):
    raw = {item["table"]: item["rows"] for item in load(folder, "raw_book_rows.json")}
    targets = load(folder, "end_balances.json")
    journals = unique(raw["journals"], ["company_id", "id"])
    unique(raw["journals"], ["company_id", "journal_number"])
    unique(raw["journals"], ["company_id", "idempotency_key"])
    unique(raw["journals"], ["company_id", "source_module", "source_event_id", "source_event_version"])
    unique(raw["lines"], ["company_id", "journal_id", "line_number"])
    approvals = unique(raw["approvals"], ["company_id", "id"])
    audits = unique(raw["audits"], ["company_id", "journal_id"])
    outbox = unique(raw["outbox"], ["company_id", "journal_id"])
    require(set(journals) == set(audits) == set(outbox), "Journal evidence differs")
    tickets = unique(raw["tickets"], ["company_id", "issuer", "ticket_number"])
    ticket_counts = Counter((t["company_id"], t["document_id"]) for t in tickets.values())
    docs = unique(raw["documents"], ["company_id", "id"])
    for journal_key, j in journals.items():
        approval = approvals[(j["company_id"], j["authorization_id"])]
        require(approval["prepared_by_id"] != approval["approved_by_id"], "Self-approval")
        audit, message = audits[journal_key], outbox[journal_key]
        require(audit["authorization_id"] == j["authorization_id"], "Audit approval differs")
        require(audit["actor_id"] == j["posted_by_id"], "Audit executor differs")
        require(audit["correlation_id"] == j["correlation_id"] == message["correlation_id"], "Financial evidence correlation differs")
        if approval["executor_id"]:
            require(approval["executor_id"] == j["posted_by_id"], "Nominated executor differs")
        if j["source_module"] == "travel_ticketing":
            doc = docs[(j["company_id"], j["source_document_id"])]
            require((doc["status"], doc["journal_id"], doc["authorization_id"], doc["executor_id"]) ==
                    ("posted", j["id"], j["authorization_id"], j["posted_by_id"]), "Source identity differs")
            require(doc["prepared_by"] == approval["prepared_by_id"] and doc["approved_by"] == approval["approved_by_id"], "Source approval actors differ")
    for key, doc in docs.items():
        if doc["status"] == "posted":
            journal = journals[(doc["company_id"], doc["journal_id"])]
            require(journal["source_document_id"] == doc["id"], "Orphan posted document")
            if doc["kind"] == "sale":
                require(ticket_counts[key] == doc["ticket_count"], "Issued ticket count differs")

    accounts = unique(raw["accounts"], ["company_id", "id"])
    control = {(m["company_id"], m["account_id"]): m["purpose"] for m in raw["controlMappings"]}
    amounts = defaultdict(lambda: [Decimal(0), Decimal(0), 0])
    snapshots = {t["company"]: t for t in targets}
    company_gl = defaultdict(lambda: defaultdict(Decimal))
    for line in raw["lines"]:
        key = (line["company_id"], line["journal_id"])
        journal = journals[key]
        debit, credit = Decimal(line["debit"]), Decimal(line["credit"])
        require((debit > 0 and credit == 0) or (credit > 0 and debit == 0), "Invalid debit/credit direction")
        amounts[key][0] += debit
        amounts[key][1] += credit
        amounts[key][2] += 1
        company, account = line["company_id"], line["account_id"]
        if journal["posting_day"] <= snapshots[company]["asOf"]:
            acc = accounts[(company, account)]
            if acc["account_subtype"] in ("cash_in_hand", "bank_account"):
                company_gl[company]["cash"] += debit-credit
            purpose = control.get((company, account))
            if purpose in ("trade_receivables", "b2b_agent_receivables"):
                company_gl[company]["ar"] += debit-credit
            if purpose == "trade_payables":
                company_gl[company]["ap"] += credit-debit
    require(set(journals) == set(amounts), "Journal has no lines")
    for debit, credit, count in amounts.values():
        require(count >= 2 and debit == credit and debit > 0, "Unbalanced journal")

    items = unique(raw["openItems"], ["company_id", "id"])
    settlements = unique(raw["settlements"], ["company_id", "id"])
    deltas = defaultdict(lambda: defaultdict(Decimal))
    corrected = defaultdict(Decimal)
    for key, item in items.items():
        require((key[0],item["document_id"]) in docs, "Orphan open item")
    for table, kind in (("receipts","receivable"),("settlements","payable"),("corrections","payable")):
        for entry in raw[table]:
            value = Decimal(entry["amount"])
            company, day = entry["company_id"], entry["posting_day"]
            doc = docs[(company,entry["document_id"])]
            require(doc["status"] == "posted" and doc["posting_day"] == day, "Allocation cutoff differs from source")
            require(value > 0, "Non-positive allocation")
            if table == "corrections":
                akey = (company,entry["allocation_id"])
                original = settlements[akey]
                require(day >= original["posting_day"], "Correction predates allocation")
                corrected[akey] += value
                require(corrected[akey] <= Decimal(original["amount"]), "Excessive source correction")
                target, value = original["item_id"], -value
            else:
                target = entry["item_id"]
            key = (company,target)
            item = items[key]
            require(item["kind"] == kind and day >= item["posting_day"], "Invalid item allocation")
            deltas[key][day] += value

    subledger = defaultdict(lambda: defaultdict(Decimal))
    for key,item in items.items():
        company = key[0]
        face, allocated, at_cutoff = Decimal(item["amount"]), Decimal(0), Decimal(0)
        for day,delta in sorted(deltas[key].items()):
            allocated += delta
            require(0 <= allocated <= face,"Dated allocation exceeds remaining capacity")
            if day <= snapshots[company]["asOf"]:
                at_cutoff = allocated
        if item["posting_day"] <= snapshots[company]["asOf"]:
            subledger[company][item["kind"]] += face-at_cutoff

    results = []
    for company,target in sorted(snapshots.items()):
        gl = company_gl[company]
        require(gl["ar"] == subledger[company]["receivable"] and gl["ap"] == subledger[company]["payable"], "Subledger differs from journal lines")
        report = dict(cashBankBalance=gl["cash"], customerReceivables=gl["ar"], outstandingPayables=gl["ap"], totalBalance=gl["cash"]+gl["ar"], netAfterPayables=gl["cash"]+gl["ar"]-gl["ap"])
        exact = {k: f"{v:.4f}" for k,v in report.items()}
        require(exact == target["raw"], "Export differs from verified dashboard")
        results.append(dict(company=company,asOf=target["asOf"],totals=exact))
    require(len(results) == 2,"Expected independently active company books")
    return dict(journals=len(journals),lines=len(raw["lines"]),documents=len(docs),issuedTickets=len(tickets),receipts=len(raw["receipts"]),supplierAllocations=len(raw["settlements"]),corrections=len(raw["corrections"]),companies=results)


if __name__ == "__main__":
    print(json.dumps(replay(Path(sys.argv[1])),indent=2))
