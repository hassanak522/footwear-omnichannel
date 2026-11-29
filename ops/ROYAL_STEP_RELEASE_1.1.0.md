# Royal Step Omnichannel - Release 1.1.0

## Release classification

Development release candidate.

This release consolidates the physical retail,
warehouse, purchasing, inventory, desktop POS,
financial operations and HQ administration platform.

Compilation success does not constitute operational
acceptance or independent production certification.

## Application architecture

- NestJS API hosted on Railway.
- PostgreSQL database hosted on Railway.
- Next.js administration application hosted on Vercel.
- Windows Electron desktop POS.
- GitHub main branch as the source baseline.
- Prisma 6.19.0 database tooling.

## Production configuration

The administration web application requires
INTERNAL_API_URL to contain the API origin.

Use the HTTPS Railway API origin without an API path,
query string, credentials or fragment.

The API requires a configured JWT_SECRET,
DATABASE_URL and a valid runtime PORT.

Do not commit production credentials.

## Database compatibility

Expected migration inventory: 60 migrations.

The latest database migration in this release baseline is:

20261128010000_r103d31_sale_cost_snapshot

No additional migration is introduced by D39-D40.

Use prisma migrate deploy for production migrations.
Never use prisma migrate reset against production.

## Operational capabilities

- Catalog and product variant administration.
- Location-based inventory and stock movements.
- Purchasing and goods receipt.
- Warehouse and branch stock transfers.
- Replenishment and stock-count workflows.
- Desktop POS sales and shift operations.
- Payment allocation and exception management.
- Returns, exchanges and refund entitlement controls.
- Financial corrective transaction governance.
- Cash reconciliation and handover.
- Clearance campaign management.
- Executive reporting and operational oversight.
- Staff administration and role-based access.

## Windows POS installation

Release version: 1.1.0.
Target architecture: Windows x64.
Installer format: NSIS executable.

Preserve existing application data before upgrading.

Do not uninstall with data removal, delete the local
database, or clear unresolved transaction records.

The installer is unsigned unless a valid code-signing
certificate has been configured separately.

Confirm installer SHA256 before distribution.

After installation, confirm the correct API address,
branch, device and cashier assignment.

Existing application identity and local database
storage conventions are retained by this release.

Data preservation across every previous installation
configuration has not been independently verified.

## Deferred functionality

- Advanced authorized offline POS transactions.
- Automated offline stock allocation and synchronization.
- Online customer storefront integration.
- Installer code signing.
- Automatic desktop application updates.
- Distributed authentication rate limiting.
- Individual session revocation.
- Automated database backup scheduling and retention.
- Demonstrated database restoration and disaster recovery.
- Authoritative historical net COGS and gross margins.

Transaction-time catalog cost evidence is not a
FIFO or weighted-average inventory valuation ledger.

Historical missing cost evidence remains unknown.

## Operational safeguards

Do not retry an uncertain financial operation blindly.

Check its existing transaction, attempt, receipt or
reconciliation record before submitting another request.

The server remains authoritative for financial and
inventory acceptance.

Database backup and recovery procedures are located at:

ops/recovery/RECOVERY_RUNBOOK.md

## Release acceptance

Production deployment status, live hardware operation,
end-to-end workflow acceptance and recovery capability
must be confirmed separately.

This document does not claim those activities have
already been completed.