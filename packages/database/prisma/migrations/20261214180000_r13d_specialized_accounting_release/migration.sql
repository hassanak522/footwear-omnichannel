BEGIN;

CREATE OR REPLACE VIEW "R13CollectionR12EventAdapter" AS

SELECT

 'PAYROLL_SETTLEMENT_COLLECTION'::TEXT
  AS "eventType",

 e."sourceId"::UUID AS "sourceId",

 e."locationId"::UUID AS "locationId",

 e."eventAt",

 e."actorId"::UUID AS "actorId",

 e."receiptReference"::TEXT AS "reference",

 e."amountPaisa"::NUMERIC/100 AS "amount",

 0::NUMERIC AS "secondaryAmount",

 e."method"::TEXT AS "channel",

 'SETTLEMENT_RECEIVABLE_COLLECTION'::TEXT
  AS "category",

 CASE

    WHEN EXISTS (

        SELECT 1

        FROM "HrPayrollFinancialReleaseRegister" release

        WHERE release.operation='ACCOUNTING_POSTING'

          AND release."executionAuthorized" IS TRUE

          AND release."disabledDependencyCount"=0

          AND release."releaseStatus"='ACTIVATION_READY'

    )

    THEN 'EVIDENCE_PRESENT'::TEXT

    ELSE 'PAYROLL_POSTING_ACTIVATION_REQUIRED'::TEXT

END
  AS "evidenceState"

FROM "R13PayrollCollectionAccountingEvidence" e

WHERE e."amountPaisa"::NUMERIC/100
 <=999999999999.99;

CREATE OR REPLACE VIEW "R13SettlementR12EventAdapter" AS

SELECT

    'PAYROLL_SETTLEMENT_AUTHORIZATION'::TEXT
        AS "eventType",

    e."approvalId" AS "sourceId",

    e."locationId",

    e."eventAt",

    e."actorId",

    e."id"::TEXT AS "reference",

    e."amountPaisa"::NUMERIC/100 AS "amount",

    e."deductionPaisa"::NUMERIC/100
        AS "secondaryAmount",

    'NON_CASH'::TEXT AS "channel",

    'FINAL_SETTLEMENT'::TEXT AS "category",

    CASE

    WHEN EXISTS (

        SELECT 1

        FROM "HrPayrollFinancialReleaseRegister" release

        WHERE release.operation='ACCOUNTING_POSTING'

          AND release."executionAuthorized" IS TRUE

          AND release."disabledDependencyCount"=0

          AND release."releaseStatus"='ACTIVATION_READY'

    )

    THEN 'EVIDENCE_PRESENT'::TEXT

    ELSE 'PAYROLL_POSTING_ACTIVATION_REQUIRED'::TEXT

END
        AS "evidenceState"

FROM "HrPayrollSettlementAccountingEvent" e;

COMMIT;
