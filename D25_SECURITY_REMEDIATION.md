# Royal Step D25 Security Remediation

## Verified dependency audit

- Original production findings: 15
- Current production findings: 1
- Original full findings: 39
- Current full findings: 1
- Critical findings: 0

## Outstanding finding

Package: lodash
Installed version: 4.17.21
Severity: High
Reported affected range: 4.0.0 - 4.17.23

A compatible patched 4.x release was not available
from the configured registry during remediation.

Known dependency owners:

- @visx/responsive
- @visx/shape
- electron-winstaller
- @malept/flatpak-bundler
- wait-on

Runtime exploitability has not been established.
The finding remains unresolved and is not waived.

Prisma Studio must not be exposed as a public
production service.

Review the exact advisory and affected functions
before approving production risk acceptance.

## Additional release conditions

- Confirm active Railway build configuration.
- Confirm Vercel Node.js 24 runtime.
- Verify Electron installer packaging compatibility.
- Complete offline POS lifecycle safeguards.
- Confirm database backup before migration.
- Keep offline authorization issuance disabled
  until operational acceptance.