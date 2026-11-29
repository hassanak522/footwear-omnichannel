# Royal Step Production Recovery Runbook

## Production components

- API: Railway
- Database: Railway PostgreSQL
- Administration web application: Vercel
- Source control: GitHub main
- Desktop POS: Windows Electron installer

## Database backup

Install PostgreSQL client tools compatible with the
production PostgreSQL server.

Required commands:

- pg_dump
- pg_restore

Run from the repository root:

    powershell.exe -NoProfile -File .\ops\recovery\Backup-RailwayDatabase.ps1 -Destination "G:\RoyalStep-SecureBackups"

Enter the public database URL securely when prompted.
Confirm the target against the Railway dashboard.

The utility produces a PostgreSQL custom-format archive
and SHA256 checksum outside the repository.

Backups contain confidential production information.
Store them in encrypted, access-controlled storage.
Never commit backups or database credentials to GitHub.

An archive listing and checksum do not prove that a
complete database recovery will succeed.

## Recommended backup policy

- Daily database backup.
- Additional backup before database migrations.
- Retain daily backups for at least 30 days.
- Retain monthly backups according to business policy.
- Maintain an encrypted off-site copy.
- Verify restoration periodically in an isolated database.

These are recommended operational policies.
Scheduling and retention are not automated by this utility.

## Database recovery

1. Suspend affected writes and identify the incident.
2. Preserve the existing database and available logs.
3. Select the appropriate backup and verify its checksum.
4. Provision a separate PostgreSQL recovery database.
5. Restore the archive into the isolated database.
6. Inspect migration history and application compatibility.
7. Reconcile inventory, sales, payments and cash records.
8. Obtain authorized approval before production cutover.
9. Update deployment configuration securely.
10. Resume operations only after recovery approval.

Never restore over the production database by default.
Do not use prisma migrate reset against production.

Database roles, grants, server configuration and external
services may require separate recovery procedures.

## Application deployment recovery

Identify the last known compatible API and web commits.
Review database migration compatibility before rollback.

Do not assume that reverting application code also
reverts database schema changes.

Preserve production data and migration history.

## POS recovery

Preserve existing Electron application data before
reinstallation or workstation replacement.

Do not delete local transaction queues or application
data while transactions remain unresolved.

Confirm branch assignment, device identity, cashier
authorization and server-recorded shift status.

Advanced offline transaction recovery remains deferred.

## Credential incidents

Revoke affected access and rotate compromised credentials.
Coordinate JWT secret rotation across dependent services.

Password resets invalidate credential-bound access tokens.
JWT secret rotation invalidates existing signed tokens.

Do not store production secrets in this document.

## Recovery ownership

Royal Step management must designate authorized owners
for database recovery, financial reconciliation,
application deployment and operational approval.

Recovery time and recovery point objectives remain
subject to business approval and demonstrated restore
capability.