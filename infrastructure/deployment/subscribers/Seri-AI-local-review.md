# Seri AI localhost review

This trial uses Qwen3 1.7B for topic selection. The model sees only terms from a fixed vocabulary and an optional previous topic. It has no report access. The application checks permissions, reads reports and formats figures. Model output cannot run a query or make a change. Some requests require choosing a suggested report. This assistant supports report questions and short follow-ups.

## Review on the existing profiles

- MY uses https://127.0.0.1:4866 and BD uses http://127.0.0.1:4868. Open chat and select Seri AI in company records. Try “Tickets today”, “And yesterday?”, “Sales investigation”, “Profit and expenses” and “What about last month?”. Figures are read when requested. The history contains snapshots for this conversation. Clear recent reports to discard them.
- Profit uses posted Income & Expense grouped totals checked against the grouped Trial Balance. Both reports must be allowed. A daily result compares to the corresponding day in the previous month, capped at month end. Month-to-date compares through the equivalent day. Read the displayed dates, particularly for different month lengths.
- Sales investigation compares equal elapsed days. It separates the change in ticket count at the earlier average price from the residual price and mix effect. With at least four positive selling days it flags a peak of at least twice the other selling days’ average. This is a review prompt. Daily totals cannot prove why an individual transaction occurred.
- Super Admin at http://127.0.0.1:4867 uses its existing owner dashboard. Try “Subscription health”, “Subscription trend” and “How many are unpaid?”. There is no connection to client ledgers. A partial month can distort comparisons.
- Assistant settings control local suggestions, recent questions and priority alerts. Preset reports can run without Qwen. The first question after idle can be slower. The model sleeps after five idle minutes and the adapter gives up after twelve seconds.

## Runtime

Use PowerShell 7 on the installed Windows computer. Run `infrastructure/deployment/subscribers/Start-LocalQwen.ps1` if the model is stopped after a reboot. It runs locally at 127.0.0.1 port 4891. No paid or cloud fallback is configured. The launcher expects the pinned files under `%LOCALAPPDATA%\Seri Mechan Accounting\Qwen-local`.

| Local file                                                 | SHA-256                                                          |
| ---------------------------------------------------------- | ---------------------------------------------------------------- |
| Ollama Qwen3 1.7B model layer saved as Qwen3-1.7B.gguf     | 3d0b790534fe4b79525fc3692950408dca41171676ed7e21db57af5c65ef6ab6 |
| llama-b13598-bin-win-cpu-x64.zip extracted into cpu-b13598 | 570a05048497678f732a779620721096a44110b7f1ee064cb8388e02fa875577 |

Keep inference.key private and outside the repository. The prepared MY web container needs the single file mounted read-only at /run/secrets/seri-qwen.key. BD and Super Admin read it under the Windows user. The model never listens on a LAN address. The model and credentials do not belong in images or hosted profiles.

For an opt-in timed test, set SERI_LOCAL_TRIAL to 1 only for the local web Vitest run of src/features/chat/qwen-local.test.ts. It uses public sample questions and no ledger or account data. Test cold starts separately from warmed latency. To disable inference, stop the local model process or turn off local language suggestions. Existing quick reports continue to work.

## Local conversation review (ADR-058, phases 35–43)

This release is for the local MY, BD and owner console profiles. Existing ledger and report permissions still apply. No external language API, outbound messages or hosted changes are required.

| Phase | What to try                                                                     | Expected result                                                                                                                                                                                           |
| ----- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 35    | Ask a question, open History, rename the conversation and reload.               | Search, pin, archive, resume, export or delete the saved thread. The next question fetches fresh figures.                                                                                                 |
| 36    | Ask “Where is Calendar?” or “Why is my receipt pending?”                        | The assistant uses help for the current menu and offers links to accessible pages. The owner console has separate subscriber guidance.                                                                    |
| 37    | Ask “How much did we sell today?”, “How much of that was cash?” and “আর গতকাল?” | The question keeps the report and date where supported. The payment breakdown shows posted customer and agent vouchers by accounting date.                                                                |
| 38    | Ask “Today's cash sell”, “Payment split today” and “Compare collections”.       | The first report covers direct customer sales, including bank and split payments. The others show voucher collections, including payments for older sales. Large ranges may require opening the register. |
| 39    | Open Your shortcuts and set the first shortcut.                                 | Reopen after reload to check the saved preference. Select Automatic to restore the default. Available shortcuts follow role permissions.                                                                  |
| 40    | On a form with a highlighted field, ask “Why can't I save?”                     | Recognised captions have suggestions. Unknown fields get generic guidance. No form values are read or changed.                                                                                            |
| 41    | Try common questions while the model is busy.                                   | Known questions use immediate local rules. Unfamiliar wording may return a suggestion or request clarification.                                                                                           |
| 42    | Expand chat, search previous messages, then press Escape.                       | The reading view collapses. History stays available at narrow widths.                                                                                                                                     |
| 43    | Repeat in a second scope and in Super Admin.                                    | The account, company, branch and effective permissions delimit history. The console owner sees only operator conversations.                                                                               |

### Privacy and recovery

Open History deliberately to resume a thread. The live conversation view keeps recent messages. Earlier replies are snapshots. New chat clears current context. To delete a saved thread use History, its menu and Confirm delete. A live deletion leaves older backup snapshots untouched. Deleting a thread cannot be undone from the app. Keep exports private. There is no way to recover a previously discarded session that was never saved.

The local history database stores encrypted conversations and the optional first shortcut separately. Conversation limits are 1,000 turns and 1,900,000 encoded bytes, whichever is reached first. Start a new chat if full. Resolve a conflict by reopening History. Do not replay uncertain writes automatically. The local model and alert switches are device preferences. Teaching a custom phrase only lasts for the current session.

Keep the keys in the protected History-058 folder outside the checkout and database snapshots. The protected recovery copies are tied to this Windows profile. A database dump alone cannot restore readable chat history. Keep separate key recovery material before changing machine or Windows profile. Never create replacement keys for existing encrypted records.

For the prepared MY container, mount the MY.json file read-only at /run/secrets/seri-history.json. Keep the existing model key mount. Verify import of pg from the web app as the runtime user with ES modules. For overlay images the existing API package can provide the same pinned driver through a web-local package link. Preserve these mounts on future replacements. BD and Super Admin load their separate files on Windows. Super Admin uses its own restricted login on the local MY installation.

The local browser fixture in tests/browser/workspace-editions.mjs accepts MY or BD and --history-check. It uses a labelled temporary chat and deletes only that chat after success. The isolated operator fixture uses --local-assistant on port 3776 and intercepts control requests. Database isolation and recovery are tested separately on disposable PostgreSQL. The review does not require an actual operator account or a hosted service.
