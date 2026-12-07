# Sabre IUR receipt intake

The ERP can receive new files from the existing Sabre Print Module. In **Ticketing → Receipt → Sabre IUR deliveries**, open a delivery to review the billed party and ticket serials. An original ticket invoice with complete evidence can be prepared in New Receipt. The operator confirms the full ticket numbers, pricing, supplier and billed party. Saving links the IUR to an unposted sale draft. Developer Hub also lists the deliveries. This flow operates independently of ENS and Sabre REST.

The bridge watches a designated folder and its monthly subfolders for new or renamed files. File events wake it immediately, followed by a short settling delay. A directory scan recovers missed events at startup and once a minute. The bridge reads files in place and keeps its own checkpoints outside the spool. After a connection failure it retries delivery. PostgreSQL identifies repeated file contents with SHA-256 and enforces the link between an IUR and its sale inside the draft transaction.

## Connect the office folder

1. Run the ERP API and web application with Migration 21 on a database approved for the pilot. The bridge needs network access to ERP and Supabase Auth. When the API runs on a different machine, use the agency's HTTPS endpoint. A localhost address refers to the bridge's own machine.
2. Assign a dedicated Supabase identity the company-scoped ticketing read and draft permissions. On the API, set `SABRE_IUR_FEED` to JSON with `tenantId`, `companyId`, the relay user's verified `actorSubject`, the invoicing `pcc`, and `environment` set to `CERT` or `PROD`. Confirm the PCC against the office feed. CERT is preview-only. Operators use their own ERP accounts for review and draft creation.
3. Extract the bridge package into `C:\ERPBridge` on the office machine or another Windows host with read-only access to the folder. The launcher, watcher and parser must share a directory. Install Node.js 24.18 or a supported newer LTS release below 27 and make `node` available to the account that runs the bridge. Keep the existing Sabre delivery process running. A watcher on a second computer can read a share while the Print Module continues producing files.
4. Copy `settings.example.json` to `settings.json` outside the input folder. Set `folder` to the live spool root, `state` to a writable private directory outside it, `apiOrigin` and `authOrigin` to the ERP and Supabase origins, and supply `publishableKey`, `tenantId` and `companyId`. The default start time is persisted on first launch. To import an authorised historical range, add a `from` UTC timestamp. Use separate checkpoint directories for different PCCs and for CERT and PROD.
5. On Windows, save the **ERP relay** credential once with the Windows account that will run the bridge, then start it. For unattended use, configure Task Scheduler to run the same launcher at startup under that account, restart on failure and allow one instance. Windows credential export is bound to that user and machine.

```powershell
Get-Credential | Export-Clixml -LiteralPath 'C:\ERPBridge\relay.xml'
& 'C:\ERPBridge\start-iur.ps1' -Settings 'C:\ERPBridge\settings.json' -CredentialFile 'C:\ERPBridge\relay.xml'
```

## What to verify in the office

Start with a direct-customer ticket and an agent ticket during normal operation. Match their IUR serials and customer codes with the existing accounting screen. Repeat one delivery and confirm that both copies open the same receipt review item. Check that the old software still receives the original file.

The parser reads fixed-width M0, M1 and M2 fields, including the M2 passenger link and ten-digit ticket serial. It also recognizes a stand-alone `AGENTSID` line like the one in the agency photo. Exactly one active Master Entry code identifies the customer type. Missing or conflicting codes require operator selection. A Sabre payment form cannot establish the billed party or collection. The bridge sends selected fields only. The original IUR, payment data and free-text remarks stay in the office spool.

EMDs, voids, exchanges, mixed documents, incomplete layouts and unsupported transactions remain available for review. Preparing their accounting transactions requires separate workflows. The screenshots do not establish the exact local export version or customer-code convention. Measure live timing from file creation through display during the office pilot. The existing Print Module host must stay online while it is the source of these files.

## Read-only inspection

The server photos show a Sabre Print Module output folder and an `AGENTSID` marker followed by a reference. They also show an `MG` record, which Sabre uses for Electronic Miscellaneous Documents. The photos provide an identifier to check on the server. The raw file layout and the legacy application's matching rules still need verification there. [Sabre IUR specification](https://developer.sabre.com/sites/default/files/2024-10/IUR%20Specs%202024%20REV%2017%20Version%2040_0.pdf)

The PowerShell inspector opens recent text and IUR files in read-only mode. It reports how often the visible marker and the documented M0 customer-number field appear, whether marker values conflict, and the count of ticket and EMD records. Its default output contains counts and transaction types. It does not send files or change the folder that the legacy accounting software uses.

Run the inspector on the Windows machine with the folder or from a machine with a read-only share. Point it at the folder where new SJPM files actually arrive.

```powershell
& .\inspect-sabre-iur.ps1 -Folder 'D:\IUR\10Oct' -Newest 10
```

Use `-ShowCustomerCodes` for a private local comparison with Master Entry. Keep the original line widths and code strings when verifying the source. Verify a known direct sale and a known agent sale. Check that the file contains the expected e-ticket or EMD record and compare it with the actual booking or issued document before using it for classification.
