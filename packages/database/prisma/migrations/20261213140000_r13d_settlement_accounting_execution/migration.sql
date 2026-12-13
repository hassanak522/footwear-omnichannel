BEGIN;

CREATE TABLE "HrPayrollSettlementAccountingEvent" (

    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    "approvalId" UUID NOT NULL UNIQUE
        REFERENCES "HrPayrollSettlementApproval"("id")
        ON DELETE RESTRICT,

    "locationId" UUID NOT NULL
        REFERENCES "Location"("id")
        ON DELETE RESTRICT,

    "currency" TEXT NOT NULL DEFAULT 'PKR',

    "amountPaisa" BIGINT NOT NULL,

    "grossPaisa" BIGINT NOT NULL,

    "deductionPaisa" BIGINT NOT NULL,

    "netPaisa" BIGINT NOT NULL,

    "accountMap" JSONB NOT NULL,

    "lines" JSONB NOT NULL,

    "calculationDigest" TEXT NOT NULL,

    "evidenceDigest" TEXT NOT NULL,

    "actorId" UUID NOT NULL
        REFERENCES "User"("id")
        ON DELETE RESTRICT,

    "eventAt" TIMESTAMP(3) NOT NULL,

    "cutoverAt" TIMESTAMP(3) NOT NULL,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CHECK ("currency"='PKR'),

    CHECK ("amountPaisa">0),

    CHECK ("grossPaisa">=0),

    CHECK ("deductionPaisa">=0),

    CHECK (
        "netPaisa"::NUMERIC =
        "grossPaisa"::NUMERIC -
        "deductionPaisa"::NUMERIC
    ),

    CHECK (jsonb_typeof("accountMap")='object'),

    CHECK (jsonb_typeof("lines")='array'),

    CHECK (
        jsonb_array_length("lines")
        BETWEEN 2 AND 50
    ),

    CHECK (
        "calculationDigest" ~ '^[a-f0-9]{64}$'
    ),

    CHECK (
        "evidenceDigest" ~ '^[a-f0-9]{64}$'
    )

);

CREATE INDEX "HrPayrollSettlementAccountingEvent_location_idx"

ON "HrPayrollSettlementAccountingEvent"(
    "locationId","eventAt"
);

CREATE FUNCTION r13d7f_validate_settlement_event()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    source RECORD;

    item JSONB;

    debit_value NUMERIC;

    credit_value NUMERIC;

    debit_total NUMERIC := 0;

    credit_total NUMERIC := 0;

    role_value TEXT;

    code_value TEXT;

    seen_roles TEXT[] := ARRAY[]::TEXT[];

    seen_codes TEXT[] := ARRAY[]::TEXT[];

    line_number INTEGER := 0;

BEGIN

    SELECT

        a."decision",

        a."approvedById",

        a."createdAt" AS "approvedAt",

        p."grossPaisa",

        p."deductionPaisa",

        p."netPaisa",

        p."calculationEvidence",

        v."calculationDigest"

    INTO STRICT source

    FROM "HrPayrollSettlementApproval" a

    JOIN "HrPayrollSettlementProposal" p

        ON p."id"=a."proposalId"

    JOIN "HrPayrollSettlementProposalVerification" v

        ON v."proposalId"=p."id"

    WHERE a."id"=NEW."approvalId";

    IF source."decision"<>'APPROVED'

       OR source."approvedById"
          IS DISTINCT FROM NEW."actorId"

       OR source."grossPaisa"
          IS DISTINCT FROM NEW."grossPaisa"

       OR source."deductionPaisa"
          IS DISTINCT FROM NEW."deductionPaisa"

       OR source."netPaisa"
          IS DISTINCT FROM NEW."netPaisa"

       OR source."calculationDigest"
          IS DISTINCT FROM NEW."calculationDigest"

       OR source."calculationEvidence"
          ->>'proposedAccountingLocationId'
          IS DISTINCT FROM NEW."locationId"::TEXT

    THEN

        RAISE EXCEPTION
            'Settlement accounting source mismatch';

    END IF;

    IF NOT EXISTS (

        SELECT 1 FROM "Location"

        WHERE "id"=NEW."locationId"

        AND "active"=TRUE

    ) THEN

        RAISE EXCEPTION
            'Active settlement accounting location required';

    END IF;

    IF NOT EXISTS (

        SELECT 1

        FROM "HrPayrollSettlementCertification" c

        JOIN "HrPayrollSettlementCertificationDecision" d

            ON d."certificationId"=c."id"

        JOIN "HrPayrollSettlementProposalVerification" v

            ON v."verificationId"=c."verificationId"

        JOIN "HrPayrollSettlementApproval" a

            ON a."proposalId"=v."proposalId"

        WHERE a."id"=NEW."approvalId"

        AND c."locationId"=NEW."locationId"

        AND c."calculationDigest"=NEW."calculationDigest"

        AND c."evidenceDigest"=NEW."evidenceDigest"

        AND d."decision"='REVIEWED'

        AND c."preparedById"<>NEW."actorId"

        AND d."decidedById"<>NEW."actorId"

        AND NOT EXISTS (

            SELECT 1

            FROM "HrPayrollSettlementCertification" newer

            WHERE newer."verificationId"=c."verificationId"

            AND newer."version">c."version"

        )

    ) THEN

        RAISE EXCEPTION
            'Independent settlement certification required';

    END IF;

    IF NEW."eventAt"
       IS DISTINCT FROM source."approvedAt"
    THEN

        RAISE EXCEPTION
            'Settlement accounting event date mismatch';

    END IF;

    PERFORM r12_accounting_assert_period(

        NEW."locationId",

        NEW."eventAt",

        NEW."cutoverAt",

        clock_timestamp() AT TIME ZONE 'UTC'

    );

    FOR item IN

        SELECT value

        FROM jsonb_array_elements(NEW."lines")

    LOOP

        line_number := line_number+1;

        role_value := item->>'accountRole';

        code_value := item->>'accountCode';

        IF COALESCE(role_value,'')
           !~ '^PAYROLL_[A-Z0-9_]+$'

           OR COALESCE(code_value,'')
           !~ '^[A-Za-z0-9_-]{2,32}$'

           OR NEW."accountMap"->>role_value
              IS DISTINCT FROM code_value

           OR role_value=ANY(seen_roles)

           OR lower(code_value)=ANY(seen_codes)

           OR item->>'lineNumber'
              IS DISTINCT FROM line_number::TEXT

        THEN

            RAISE EXCEPTION
                'Invalid settlement account mapping';

        END IF;

        IF COALESCE(item->>'debitPaisa','')
           !~ '^[0-9]+$'

           OR COALESCE(item->>'creditPaisa','')
           !~ '^[0-9]+$'

        THEN

            RAISE EXCEPTION
                'Invalid settlement journal amount';

        END IF;

        debit_value :=
            (item->>'debitPaisa')::NUMERIC;

        credit_value :=
            (item->>'creditPaisa')::NUMERIC;

        IF debit_value>99999999999999

           OR credit_value>99999999999999

           OR (
               debit_value>0 AND credit_value>0
           )

           OR (
               debit_value=0 AND credit_value=0
           )

        THEN

            RAISE EXCEPTION
                'Invalid settlement journal direction';

        END IF;

        debit_total := debit_total+debit_value;

        credit_total := credit_total+credit_value;

        seen_roles :=
            array_append(seen_roles,role_value);

        seen_codes :=
            array_append(seen_codes,lower(code_value));

    END LOOP;

    IF debit_total<=0

       OR debit_total<>credit_total

       OR debit_total<>NEW."amountPaisa"

       OR debit_total<>

          NEW."grossPaisa"::NUMERIC+

          GREATEST(-NEW."netPaisa"::NUMERIC,0)

    THEN

        RAISE EXCEPTION
            'Settlement accounting totals do not reconcile';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER a_r13d7f_serialize_settlement_event

BEFORE INSERT

ON "HrPayrollSettlementAccountingEvent"

FOR EACH ROW

EXECUTE FUNCTION r13d_serialize_payroll_execution();

CREATE TRIGGER b_r13d7f_validate_settlement_event

BEFORE INSERT

ON "HrPayrollSettlementAccountingEvent"

FOR EACH ROW

EXECUTE FUNCTION r13d7f_validate_settlement_event();

CREATE TRIGGER r13d7f_immutable_settlement_event

BEFORE UPDATE OR DELETE

ON "HrPayrollSettlementAccountingEvent"

FOR EACH ROW

EXECUTE FUNCTION r13d_immutable_financial_history();


-- R12-compatible settlement event adapter.

CREATE VIEW "R13SettlementR12EventAdapter" AS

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

    'PAYROLL_POSTING_ACTIVATION_REQUIRED'::TEXT
        AS "evidenceState"

FROM "HrPayrollSettlementAccountingEvent" e;


CREATE VIEW "R13SettlementR12LineAdapter" AS

SELECT

    'PAYROLL_SETTLEMENT_AUTHORIZATION'::TEXT
        AS "eventType",

    e."approvalId" AS "sourceId",

    e."locationId",

    e."eventAt",

    (l.value->>'lineNumber')::INTEGER
        AS "lineNumber",

    l.value->>'accountRole'
        AS "accountRole",

    (l.value->>'debitPaisa')::NUMERIC/100
        AS "debit",

    (l.value->>'creditPaisa')::NUMERIC/100
        AS "credit"

FROM "HrPayrollSettlementAccountingEvent" e

CROSS JOIN LATERAL

    jsonb_array_elements(e."lines") l(value);


-- Preserve all existing economic events and lines.

DO $$
DECLARE

    definition TEXT;

BEGIN

    SELECT pg_get_viewdef(
        '"R12AccountingEventRegister"'::REGCLASS,
        FALSE
    )
    INTO definition;

    definition := regexp_replace(
        definition,
        ';[[:space:]]*$',
        ''
    );

    EXECUTE

        'CREATE OR REPLACE VIEW '
        || '"R12AccountingEventRegister" AS '

        || 'SELECT * FROM ('
        || definition
        || ') existing_events '

        || 'UNION ALL SELECT * FROM '
        || '"R13SettlementR12EventAdapter"';

END;
$$;


DO $$
DECLARE

    definition TEXT;

BEGIN

    SELECT pg_get_viewdef(
        '"R12AccountingProposedLine"'::REGCLASS,
        FALSE
    )
    INTO definition;

    definition := regexp_replace(
        definition,
        ';[[:space:]]*$',
        ''
    );

    EXECUTE

        'CREATE OR REPLACE VIEW '
        || '"R12AccountingProposedLine" AS '

        || 'SELECT * FROM ('
        || definition
        || ') existing_lines '

        || 'UNION ALL SELECT * FROM '
        || '"R13SettlementR12LineAdapter"';

END;
$$;


-- Settlement credit recognition depends on the
-- original employee credit disbursement journal.

DO $$
DECLARE

    definition TEXT;

BEGIN

    SELECT pg_get_viewdef(
        '"R13PayrollAccountingDependency"'::REGCLASS,
        FALSE
    )
    INTO definition;

    definition := regexp_replace(
        definition,
        ';[[:space:]]*$',
        ''
    );

    EXECUTE

        'CREATE OR REPLACE VIEW '
        || '"R13PayrollAccountingDependency" AS '

        || 'SELECT * FROM ('
        || definition
        || ') existing_dependencies '

        || 'UNION ALL '

        || 'SELECT DISTINCT '

        || '''PAYROLL_SETTLEMENT_AUTHORIZATION''::TEXT,'

        || 'r."approvalId",'

        || '''PAYROLL_CREDIT_DISBURSEMENT''::TEXT,'

        || 'r."disbursementId" '

        || 'FROM "HrPayrollSettlementCreditRecovery" r';

END;
$$;


CREATE VIEW "R13SettlementAccountingRegister" AS

SELECT

    e.*,

    COALESCE(p."postedCount",0)
        AS "postedCount",

    CASE

        WHEN COALESCE(p."postedCount",0)>1

            THEN 'DUPLICATE_RECOGNITION'

        WHEN COALESCE(p."postedCount",0)=1

            THEN 'POSTED'

        ELSE 'POSTING_ACTIVATION_REQUIRED'

    END::TEXT AS "accountingStatus",

    FALSE AS "postingAuthorized"

FROM "HrPayrollSettlementAccountingEvent" e

LEFT JOIN LATERAL (

    SELECT COUNT(*) AS "postedCount"

    FROM "R13PayrollPostedJournalRegister" j

    WHERE j."eventType"=
        'PAYROLL_SETTLEMENT_AUTHORIZATION'

    AND j."sourceId"=e."approvalId"

    AND j."locationId"=e."locationId"

    AND j."journalStatus"='POSTED'

) p ON TRUE;

COMMIT;
