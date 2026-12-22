# Recover the local BD and MY test installations

These steps apply to the Windows development and private staging installations. They rehearse a restore into a new PostgreSQL instance with no network. They never replace a running database.

## What to keep separate

- **Offline Recovery Kit** belongs on a protected, encrypted offline device controlled by the owner. Move it from `%LOCALAPPDATA%\Seri Mechan Accounting\Offline Recovery Kit`. Both JSON files contain usable decryption keys. Anyone holding a file and the corresponding backups can read their contents. Never put either JSON file in Git, a chat, a ticket or the backup folder.
- **Encrypted data** lives in `%LOCALAPPDATA%\Seri Mechan Accounting\Country Recovery`. Preserve complete timestamped snapshot directories with their exact names, including the encrypted dumps and `complete.json`. Arrange a separate protected copy on another device before relying on these backups for loss of the host. Leave Windows-specific `keys.dpapi`, job scripts and status files on the original PC. No installed data is sent to Google Drive.
- **Service configuration** requires a separate recovery plan. This job captures PostgreSQL databases. It excludes Docker images, deploy-time secrets, tunnel credentials, mail provider keys and files held outside PostgreSQL. A database restore alone cannot bring the sites online.

| Profile  | Databases                                             |
| -------- | ----------------------------------------------------- |
| bd-local | BD development ERP and identity                       |
| bd-stage | BD staging ERP and identity                           |
| my-local | MY prepared development ERP                           |
| my-stage | MY subscriptions, including Super Admin, and identity |

The `Seri-Mechan-Recovery-v1.json` file contains one key per profile. The independent `Phase2C-Dummy-Archives-v1.json` file is only for the two encrypted dummy archives downloaded from Drive on the earlier rehearsal. The scheduled task uses Windows user protection and does not need either portable file present.

## Check daily operation

Use PowerShell 7.4 or later on Windows and the local Docker Desktop Linux engine. Run from the repository root.

```powershell
$tool = '.\infrastructure\deployment\private-rehearsal\CountryRecovery.ps1'
Get-ScheduledTaskInfo -TaskName 'Seri Mechan - local encrypted country backups' |
  Select-Object LastRunTime, LastTaskResult, NextRunTime
& $tool -Action Status
```

The job runs at 02:15 **Windows local time** (UTC+8 on the tested machine). Keep the owner signed in and Docker running. The task can start after a missed run and retry failures up to three times every 30 minutes. Check the PowerShell executable and the scheduled task after system or runtime upgrades. The task runs a protected copy of the scripts, so a Git update alone will not replace it.

A zero task result means the capture finished successfully. Check all four profiles. `Stale` means the latest completed capture is over 30 hours old. `Restored` records whether the selected snapshot previously passed an isolated restore. Daily capture checks encryption by reading each file back. A new snapshot needs its own restore test. A quiet database is required. Writes detected between the before and after measurements cause capture to fail. Investigate failures in `last-job.json`, check disk space and retry during a quiet interval. The job skips overlapping runs and does not remove previous backups. It refuses new captures below 2 GiB free.

## Test an installed snapshot

Use only an authorised local test machine and trusted archives. Have the pinned PostgreSQL 17.12 Alpine image available locally. For a **new empty** Windows profile only, `& $tool -Action Initialize` creates a new private vault and new keys for future backups. Never overwrite the original portable file. The new keys cannot read older backups. Copy the original encrypted snapshot directory into the new vault without renaming it. Mount the original portable kit separately.

```powershell
$profile = 'bd-stage'
$snapshot = Read-Host 'Exact original snapshot directory name'
$originalKey = Read-Host 'Full path of the original Seri-Mechan-Recovery-v1.json on protected storage'
& $tool -Action Verify -Profile $profile -Snapshot $snapshot -RecoveryFile $originalKey
```

Status checks expect all four profiles. Verification can run on an individual set. Verify BD before MY. Remove the portable storage after verification.

Each restore checks the authenticated archive, per-table row counts and content digests, table ownership, grants and row-security settings. The isolated target has temporary storage, no production login passwords and no access to the source database. Expect one verification result per database. Any failure requires investigation before relying on that snapshot. Select an earlier verified set if necessary. Do not copy a restored database onto a live company as a test.

## Test the two earlier dummy archives

Follow the [Phase 2C replay procedure](phase-2c-dashboard-recovery.md#repeat-safely) using the encrypted download in a new private folder, the exact original filename and the matching BDT or MYR currency. For replay, `ERP_RECOVERY_KEY_FILE` accepts the path to `Phase2C-Dummy-Archives-v1.json` directly. No raw-key export is needed. The historical single 32-byte test key format still works. New captures still require fresh independent keys. Require a successful restore test, the portable-key validation test, the `PRIVATE_RECOVERY` trace and a new local verification report.
