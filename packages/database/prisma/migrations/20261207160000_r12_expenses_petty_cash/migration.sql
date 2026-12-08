BEGIN;

CREATE TABLE "R12ExpenseLocationControl" (

    "locationId" UUID PRIMARY KEY
        REFERENCES "Location"("id") ON DELETE RESTRICT,

    "revision" BIGINT NOT NULL DEFAULT 0,

    CHECK ("revision" >= 0)

);

CREATE TABLE "R12ExpenseRequest" (

    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    "requestId" UUID NOT NULL UNIQUE,

    "requestNumber" TEXT NOT NULL UNIQUE,

    "locationId" UUID NOT NULL
        REFERENCES "Location"("id") ON DELETE RESTRICT,

    "kind" TEXT NOT NULL,

    "category" TEXT NOT NULL,

    "method" TEXT NOT NULL,

    "amount" NUMERIC(12,2) NOT NULL,

    "beneficiary" TEXT NOT NULL,

    "description" TEXT NOT NULL,

    "documentReference" TEXT NOT NULL,

    "requestedById" UUID NOT NULL
        REFERENCES "User"("id") ON DELETE RESTRICT,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CHECK ("amount" > 0),

    CHECK ("kind" IN (
        'EXPENSE',
        'PETTY_CASH_FUNDING',
        'PETTY_CASH_RETURN'
    )),

    CHECK (

        (
            "kind" = 'EXPENSE'

            AND "category" IN (
                'RENT',
                'UTILITIES',
                'TRANSPORT',
                'MAINTENANCE',
                'OFFICE_SUPPLIES',
                'MARKETING',
                'PACKAGING',
                'STAFF_WELFARE',
                'PROFESSIONAL_SERVICES',
                'COMMUNICATION',
                'OTHER'
            )

            AND "method" IN (
                'PETTY_CASH',
                'BANK_TRANSFER',
                'CARD'
            )
        )

        OR

        (
            "kind" = 'PETTY_CASH_FUNDING'
            AND "category" = 'CASH_FUNDING'
            AND "method" IN (
                'BANK_TRANSFER',
                'EXTERNAL_CASH'
            )
        )

        OR

        (
            "kind" = 'PETTY_CASH_RETURN'
            AND "category" = 'CASH_RETURN'
            AND "method" IN (
                'BANK_TRANSFER',
                'EXTERNAL_CASH'
            )
        )

    ),

    CHECK (
        length(trim("beneficiary")) BETWEEN 3 AND 200
    ),

    CHECK (
        length(trim("description")) BETWEEN 5 AND 1000
    ),

    CHECK (
        length(trim("documentReference")) BETWEEN 3 AND 200
    )

);

CREATE INDEX "R12ExpenseRequest_locationId_createdAt_idx"
ON "R12ExpenseRequest"("locationId","createdAt");

CREATE TABLE "R12ExpenseDecision" (

    "requestId" UUID PRIMARY KEY
        REFERENCES "R12ExpenseRequest"("id")
        ON DELETE RESTRICT,

    "operationId" UUID NOT NULL UNIQUE,

    "decision" TEXT NOT NULL,

    "reason" TEXT NOT NULL,

    "decidedById" UUID NOT NULL
        REFERENCES "User"("id") ON DELETE RESTRICT,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CHECK ("decision" IN ('APPROVED','REJECTED')),

    CHECK (
        length(trim("reason")) BETWEEN 5 AND 500
    )

);

CREATE TABLE "R12ExpensePosting" (

    "requestId" UUID PRIMARY KEY
        REFERENCES "R12ExpenseRequest"("id")
        ON DELETE RESTRICT,

    "operationId" UUID NOT NULL UNIQUE,

    "postingNumber" TEXT NOT NULL UNIQUE,

    "paymentReference" TEXT NOT NULL,

    "evidenceReference" TEXT NOT NULL,

    "postedById" UUID NOT NULL
        REFERENCES "User"("id") ON DELETE RESTRICT,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CHECK (
        length(trim("paymentReference")) BETWEEN 3 AND 200
    ),

    CHECK (
        length(trim("evidenceReference")) BETWEEN 3 AND 200
    )

);

CREATE UNIQUE INDEX "R12ExpensePosting_payment_evidence_unique"

ON "R12ExpensePosting" (
    lower(trim("paymentReference"))
);

CREATE TABLE "R12PettyCashCount" (

    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    "requestId" UUID NOT NULL UNIQUE,

    "locationId" UUID NOT NULL
        REFERENCES "Location"("id") ON DELETE RESTRICT,

    "expectedBalance" NUMERIC(18,2) NOT NULL DEFAULT 0,

    "actualBalance" NUMERIC(18,2) NOT NULL,

    "variance" NUMERIC(18,2) NOT NULL DEFAULT 0,

    "reason" TEXT NOT NULL,

    "documentReference" TEXT NOT NULL,

    "countedById" UUID NOT NULL
        REFERENCES "User"("id") ON DELETE RESTRICT,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CHECK ("expectedBalance" >= 0),

    CHECK ("actualBalance" >= 0),

    CHECK (
        "variance" =
        "actualBalance" - "expectedBalance"
    ),

    CHECK (
        length(trim("reason")) BETWEEN 5 AND 500
    ),

    CHECK (
        length(trim("documentReference")) BETWEEN 3 AND 200
    )

);

CREATE INDEX "R12PettyCashCount_locationId_createdAt_idx"
ON "R12PettyCashCount"("locationId","createdAt");

-- ==========================================================
-- IMMUTABLE FINANCIAL HISTORY
-- ==========================================================

CREATE FUNCTION r12_expense_history_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    RAISE EXCEPTION
        'Expense and petty cash history is immutable';

END;
$$;

CREATE TRIGGER r12_expense_request_immutable
BEFORE UPDATE OR DELETE ON "R12ExpenseRequest"
FOR EACH ROW
EXECUTE FUNCTION r12_expense_history_immutable();

CREATE TRIGGER r12_expense_decision_immutable
BEFORE UPDATE OR DELETE ON "R12ExpenseDecision"
FOR EACH ROW
EXECUTE FUNCTION r12_expense_history_immutable();

CREATE TRIGGER r12_expense_posting_immutable
BEFORE UPDATE OR DELETE ON "R12ExpensePosting"
FOR EACH ROW
EXECUTE FUNCTION r12_expense_history_immutable();

CREATE TRIGGER r12_petty_cash_count_immutable
BEFORE UPDATE OR DELETE ON "R12PettyCashCount"
FOR EACH ROW
EXECUTE FUNCTION r12_expense_history_immutable();

-- ==========================================================
-- LOCATION SERIALIZATION
-- ==========================================================

CREATE FUNCTION r12_expense_serialize_location(
    p_location UUID
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN

    INSERT INTO "R12ExpenseLocationControl"(
        "locationId",
        "revision"
    )
    VALUES(p_location,0)

    ON CONFLICT ("locationId")
    DO NOTHING;

    UPDATE "R12ExpenseLocationControl"

    SET "revision" = "revision" + 1

    WHERE "locationId" = p_location;

END;
$$;

-- ==========================================================
-- AUTHORITATIVE PETTY CASH BALANCE
-- ==========================================================

CREATE FUNCTION r12_petty_cash_balance(
    p_location UUID
)
RETURNS NUMERIC
LANGUAGE SQL
VOLATILE
AS $$

    SELECT COALESCE(

        SUM(

            CASE

                WHEN r."kind" = 'PETTY_CASH_FUNDING'
                THEN r."amount"

                WHEN r."kind" = 'PETTY_CASH_RETURN'
                THEN -r."amount"

                WHEN r."kind" = 'EXPENSE'
                 AND r."method" = 'PETTY_CASH'
                THEN -r."amount"

                ELSE 0

            END

        ),0

    )

    FROM "R12ExpenseRequest" r

    JOIN "R12ExpensePosting" p
        ON p."requestId" = r."id"

    WHERE r."locationId" = p_location;

$$;

-- ==========================================================
-- ACCOUNTING PERIOD PROTECTION
-- ==========================================================

CREATE FUNCTION r12_expense_assert_period_open(

    p_location UUID,

    p_effective_at TIMESTAMP

)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN

    LOCK TABLE "FinancePeriodLock" IN SHARE MODE;

    IF EXISTS (

        SELECT 1

        FROM "FinancePeriodLock"

        WHERE "locationId" = p_location

          AND "periodStart" <= p_effective_at

          AND "periodEnd" >= p_effective_at

    ) THEN

        RAISE EXCEPTION
            'Expense transaction falls within a locked financial period';

    END IF;

END;
$$;

-- ==========================================================
-- REQUEST VALIDATION
-- ==========================================================

CREATE FUNCTION r12_expense_request_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    IF NOT EXISTS (

        SELECT 1

        FROM "Location"

        WHERE "id" = NEW."locationId"

          AND "active" = true

    ) THEN

        RAISE EXCEPTION
            'Active financial location required';

    END IF;

    NEW."createdAt" := CURRENT_TIMESTAMP;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_expense_request_guard_trigger

BEFORE INSERT ON "R12ExpenseRequest"

FOR EACH ROW

EXECUTE FUNCTION r12_expense_request_guard();

-- ==========================================================
-- INDEPENDENT APPROVAL
-- ==========================================================

CREATE FUNCTION r12_expense_decision_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    v_requester UUID;

BEGIN

    SELECT "requestedById"

    INTO STRICT v_requester

    FROM "R12ExpenseRequest"

    WHERE "id" = NEW."requestId"

    FOR UPDATE;

    IF NEW."decidedById" = v_requester THEN

        RAISE EXCEPTION
            'Independent expense approval required';

    END IF;

    NEW."createdAt" := CURRENT_TIMESTAMP;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_expense_decision_guard_trigger

BEFORE INSERT ON "R12ExpenseDecision"

FOR EACH ROW

EXECUTE FUNCTION r12_expense_decision_guard();

-- ==========================================================
-- EXPENSE POSTING INTEGRITY
-- ==========================================================

CREATE FUNCTION r12_expense_posting_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    v_request "R12ExpenseRequest"%ROWTYPE;

    v_decision TEXT;

    v_approver UUID;

    v_balance NUMERIC;

BEGIN

    SELECT *

    INTO STRICT v_request

    FROM "R12ExpenseRequest"

    WHERE "id" = NEW."requestId"

    FOR UPDATE;

    SELECT "decision","decidedById"

    INTO v_decision,v_approver

    FROM "R12ExpenseDecision"

    WHERE "requestId" = NEW."requestId";

    IF v_decision IS DISTINCT FROM 'APPROVED' THEN

        RAISE EXCEPTION
            'Approved expense or cash request required';

    END IF;

    IF NEW."postedById" = v_approver THEN

        RAISE EXCEPTION
            'Posting must be independent of approval';

    END IF;

    IF NOT EXISTS (

        SELECT 1
        FROM "Location"
        WHERE "id" = v_request."locationId"
          AND "active" = true

    ) THEN

        RAISE EXCEPTION
            'Expense posting location is inactive';

    END IF;

    NEW."createdAt" := CURRENT_TIMESTAMP;

    PERFORM r12_expense_assert_period_open(

        v_request."locationId",

        NEW."createdAt"

    );

    PERFORM r12_expense_serialize_location(
        v_request."locationId"
    );

    v_balance := r12_petty_cash_balance(
        v_request."locationId"
    );

    IF v_balance < 0 THEN

        RAISE EXCEPTION
            'Existing petty cash balance is inconsistent';

    END IF;

    IF (

        v_request."kind" = 'PETTY_CASH_RETURN'

        OR (

            v_request."kind" = 'EXPENSE'

            AND v_request."method" = 'PETTY_CASH'

        )

    ) AND v_request."amount" > v_balance THEN

        RAISE EXCEPTION
            'Insufficient available petty cash';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_expense_posting_guard_trigger

BEFORE INSERT ON "R12ExpensePosting"

FOR EACH ROW

EXECUTE FUNCTION r12_expense_posting_guard();

-- ==========================================================
-- PETTY CASH COUNT AND RECONCILIATION
-- ==========================================================

CREATE FUNCTION r12_petty_cash_count_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    IF NOT EXISTS (

        SELECT 1

        FROM "Location"

        WHERE "id" = NEW."locationId"

          AND "active" = true

    ) THEN

        RAISE EXCEPTION
            'Active petty cash location required';

    END IF;

    PERFORM r12_expense_serialize_location(
        NEW."locationId"
    );

    NEW."createdAt" := CURRENT_TIMESTAMP;

    NEW."expectedBalance" :=
        r12_petty_cash_balance(NEW."locationId");

    NEW."variance" :=
        NEW."actualBalance" - NEW."expectedBalance";

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_petty_cash_count_guard_trigger

BEFORE INSERT ON "R12PettyCashCount"

FOR EACH ROW

EXECUTE FUNCTION r12_petty_cash_count_guard();

-- ==========================================================
-- EXPENSE REGISTER
-- ==========================================================

CREATE VIEW "R12ExpenseRegister" AS

SELECT

    r.*,

    COALESCE(d."decision",'PENDING') AS "decision",

    d."reason" AS "decisionReason",

    d."decidedById",

    d."createdAt" AS "decidedAt",

    p."postingNumber",

    p."paymentReference",

    p."evidenceReference",

    p."postedById",

    p."createdAt" AS "postedAt",

    CASE

        WHEN p."requestId" IS NOT NULL
            THEN 'POSTED'

        WHEN d."decision" = 'REJECTED'
            THEN 'REJECTED'

        WHEN d."decision" = 'APPROVED'
            THEN 'APPROVED'

        ELSE 'PENDING'

    END AS "status",

    CASE

        WHEN p."requestId" IS NOT NULL
         AND r."kind" = 'EXPENSE'
        THEN r."amount"

        ELSE 0

    END AS "recognizedExpense",

    CASE

        WHEN p."requestId" IS NULL
        THEN 0

        WHEN r."kind" = 'PETTY_CASH_FUNDING'
        THEN r."amount"

        WHEN r."kind" = 'PETTY_CASH_RETURN'
        THEN -r."amount"

        WHEN r."kind" = 'EXPENSE'
         AND r."method" = 'PETTY_CASH'
        THEN -r."amount"

        ELSE 0

    END AS "pettyCashMovement"

FROM "R12ExpenseRequest" r

LEFT JOIN "R12ExpenseDecision" d
    ON d."requestId" = r."id"

LEFT JOIN "R12ExpensePosting" p
    ON p."requestId" = r."id";

CREATE VIEW "R12ExpenseLocationSummary" AS

SELECT

    l."id" AS "locationId",

    COALESCE(SUM(r."recognizedExpense"),0)
        AS "totalExpenses",

    COALESCE(SUM(r."pettyCashMovement"),0)
        AS "pettyCashBalance",

    COALESCE(

        SUM(r."amount") FILTER (

            WHERE r."status" = 'POSTED'

              AND r."kind" = 'PETTY_CASH_FUNDING'

        ),0

    ) AS "totalFunding",

    COALESCE(

        SUM(r."amount") FILTER (

            WHERE r."status" = 'POSTED'

              AND r."kind" = 'PETTY_CASH_RETURN'

        ),0

    ) AS "totalCashReturned",

    COALESCE(

        SUM(r."amount") FILTER (

            WHERE r."status" = 'POSTED'

              AND r."kind" = 'EXPENSE'

              AND r."method" = 'PETTY_CASH'

        ),0

    ) AS "pettyCashExpenses",

    COUNT(*) FILTER (

        WHERE r."status" = 'PENDING'

    ) AS "pendingRequests",

    COUNT(*) FILTER (

        WHERE r."status" = 'APPROVED'

    ) AS "approvedUnpostedRequests"

FROM "Location" l

LEFT JOIN "R12ExpenseRegister" r
    ON r."locationId" = l."id"

GROUP BY l."id";

COMMIT;