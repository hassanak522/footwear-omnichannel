BEGIN;

CREATE TABLE "R12ExpenseOperationGate" (

    "operationId" UUID PRIMARY KEY,

    "actorId" UUID NOT NULL
        REFERENCES "User"("id") ON DELETE RESTRICT,

    "revision" BIGINT NOT NULL DEFAULT 0,

    "cancelled" BOOLEAN NOT NULL DEFAULT false,

    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CHECK ("revision" >= 0)

);

CREATE TABLE "R12ExpenseGovernanceRequest" (

    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    "operationId" UUID NOT NULL UNIQUE,

    "locationId" UUID NOT NULL
        REFERENCES "Location"("id") ON DELETE RESTRICT,

    "kind" TEXT NOT NULL,

    "expenseId" UUID
        REFERENCES "R12ExpenseRequest"("id") ON DELETE RESTRICT,

    "countId" UUID
        REFERENCES "R12PettyCashCount"("id") ON DELETE RESTRICT,

    "monthStart" DATE,

    "category" TEXT,

    "amount" NUMERIC(18,2),

    "approvalThreshold" NUMERIC(18,2),

    "reason" TEXT NOT NULL,

    "documentReference" TEXT NOT NULL,

    "requestedById" UUID NOT NULL
        REFERENCES "User"("id") ON DELETE RESTRICT,

    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CHECK (
        "kind" IN (
            'BUDGET',
            'EXPENSE_REVERSAL',
            'VARIANCE_REVIEW'
        )
    ),

    CHECK (
        length(trim("reason")) BETWEEN 5 AND 1000
    ),

    CHECK (
        length(trim("documentReference")) BETWEEN 3 AND 200
    ),

    CHECK (

        (
            "kind" = 'BUDGET'

            AND "expenseId" IS NULL
            AND "countId" IS NULL

            AND "monthStart" IS NOT NULL
            AND EXTRACT(DAY FROM "monthStart") = 1

            AND "category" IS NOT NULL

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

            AND "amount" IS NOT NULL
            AND "amount" >= 0

            AND "approvalThreshold" IS NOT NULL
            AND "approvalThreshold" >= 0
            AND "approvalThreshold" <= "amount"
        )

        OR

        (
            "kind" = 'EXPENSE_REVERSAL'
            AND "expenseId" IS NOT NULL
            AND "countId" IS NULL
            AND "monthStart" IS NULL
            AND "category" IS NULL
            AND "amount" IS NULL
            AND "approvalThreshold" IS NULL
        )

        OR

        (
            "kind" = 'VARIANCE_REVIEW'
            AND "expenseId" IS NULL
            AND "countId" IS NOT NULL
            AND "monthStart" IS NULL
            AND "category" IS NULL
            AND "amount" IS NULL
            AND "approvalThreshold" IS NULL
        )

    )

);

CREATE INDEX "R12ExpenseGovernanceRequest_locationId_createdAt_idx"

ON "R12ExpenseGovernanceRequest"("locationId","createdAt");

CREATE TABLE "R12ExpenseGovernanceAction" (

    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    "operationId" UUID NOT NULL UNIQUE,

    "proposalId" UUID NOT NULL
        REFERENCES "R12ExpenseGovernanceRequest"("id")
        ON DELETE RESTRICT,

    "stage" TEXT NOT NULL,

    "decision" TEXT NOT NULL,

    "reason" TEXT NOT NULL,

    "documentReference" TEXT NOT NULL,

    "actorId" UUID NOT NULL
        REFERENCES "User"("id") ON DELETE RESTRICT,

    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    UNIQUE ("proposalId","stage"),

    CHECK (
        (
            "stage" = 'DECISION'
            AND "decision" IN ('APPROVED','REJECTED')
        )
        OR
        (
            "stage" = 'POST'
            AND "decision" = 'POSTED'
        )
    ),

    CHECK (
        length(trim("reason")) BETWEEN 5 AND 1000
    ),

    CHECK (
        length(trim("documentReference")) BETWEEN 3 AND 200
    )

);

CREATE TABLE "R12ExpenseSecondApproval" (

    "expenseId" UUID PRIMARY KEY
        REFERENCES "R12ExpenseRequest"("id")
        ON DELETE RESTRICT,

    "operationId" UUID NOT NULL UNIQUE,

    "reason" TEXT NOT NULL,

    "documentReference" TEXT NOT NULL,

    "approvedById" UUID NOT NULL
        REFERENCES "User"("id") ON DELETE RESTRICT,

    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CHECK (
        length(trim("reason")) BETWEEN 5 AND 1000
    ),

    CHECK (
        length(trim("documentReference")) BETWEEN 3 AND 200
    )

);

CREATE TRIGGER r12_expense_governance_request_immutable

BEFORE UPDATE OR DELETE
ON "R12ExpenseGovernanceRequest"

FOR EACH ROW

EXECUTE FUNCTION r12_expense_history_immutable();

CREATE TRIGGER r12_expense_governance_action_immutable

BEFORE UPDATE OR DELETE
ON "R12ExpenseGovernanceAction"

FOR EACH ROW

EXECUTE FUNCTION r12_expense_history_immutable();

CREATE TRIGGER r12_expense_second_approval_immutable

BEFORE UPDATE OR DELETE
ON "R12ExpenseSecondApproval"

FOR EACH ROW

EXECUTE FUNCTION r12_expense_history_immutable();

-- ==========================================================
-- GOVERNANCE REGISTER
-- ==========================================================

CREATE VIEW "R12ExpenseGovernanceRegister" AS

SELECT

    g.*,

    d."decision",

    d."actorId" AS "approvedById",

    d."reason" AS "decisionReason",

    d."createdAt" AS "decidedAt",

    p."actorId" AS "postedById",

    p."reason" AS "postingReason",

    p."documentReference" AS "postingReference",

    p."createdAt" AS "postedAt",

    CASE

        WHEN p."id" IS NOT NULL THEN 'POSTED'

        WHEN d."decision" = 'REJECTED' THEN 'REJECTED'

        WHEN d."decision" = 'APPROVED' THEN 'APPROVED'

        ELSE 'PENDING'

    END AS "status"

FROM "R12ExpenseGovernanceRequest" g

LEFT JOIN "R12ExpenseGovernanceAction" d
    ON d."proposalId" = g."id"
    AND d."stage" = 'DECISION'

LEFT JOIN "R12ExpenseGovernanceAction" p
    ON p."proposalId" = g."id"
    AND p."stage" = 'POST';

-- ==========================================================
-- AUTHORITATIVE REVERSAL REGISTER
-- ==========================================================

CREATE VIEW "R12ExpenseReversalRegister" AS

SELECT

    g."id",

    g."expenseId",

    g."locationId",

    e."category",

    e."method",

    e."amount",

    e."requestNumber",

    g."postingReference",

    g."postedById",

    g."postedAt"

FROM "R12ExpenseGovernanceRegister" g

JOIN "R12ExpenseRequest" e
    ON e."id" = g."expenseId"

WHERE g."kind" = 'EXPENSE_REVERSAL'

  AND g."status" = 'POSTED';

CREATE VIEW "R12ExpenseBudgetRegister" AS

SELECT

    "id",

    "locationId",

    "monthStart",

    "category",

    "amount" AS "budgetAmount",

    "approvalThreshold",

    "postedAt",

    "postedById"

FROM "R12ExpenseGovernanceRegister"

WHERE "kind" = 'BUDGET'

  AND "status" = 'POSTED';

-- ==========================================================
-- RECOGNIZED EXPENSE REPORTING
-- ==========================================================

CREATE VIEW "R12ExpenseMonthlyRegister" AS

SELECT

    "locationId",

    "monthStart",

    "category",

    SUM("grossExpense") AS "grossExpense",

    SUM("reversalAmount") AS "reversalAmount",

    SUM("grossExpense") -
        SUM("reversalAmount") AS "netExpense"

FROM (

    SELECT

        e."locationId",

        date_trunc(
            'month',p."createdAt"
        )::DATE AS "monthStart",

        e."category",

        e."amount" AS "grossExpense",

        0::NUMERIC AS "reversalAmount"

    FROM "R12ExpenseRequest" e

    JOIN "R12ExpensePosting" p
        ON p."requestId" = e."id"

    WHERE e."kind" = 'EXPENSE'

    UNION ALL

    SELECT

        r."locationId",

        date_trunc(
            'month',r."postedAt"
        )::DATE AS "monthStart",

        r."category",

        0::NUMERIC AS "grossExpense",

        r."amount" AS "reversalAmount"

    FROM "R12ExpenseReversalRegister" r

) events

GROUP BY
    "locationId",
    "monthStart",
    "category";

-- ==========================================================
-- PETTY CASH RECOVERY FROM CONFIRMED EXPENSE REVERSALS
-- ==========================================================

CREATE OR REPLACE FUNCTION r12_petty_cash_balance(
    p_location UUID
)
RETURNS NUMERIC
LANGUAGE SQL
VOLATILE
AS $$

    SELECT

        COALESCE((

            SELECT SUM(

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

            )

            FROM "R12ExpenseRequest" r

            JOIN "R12ExpensePosting" p
                ON p."requestId" = r."id"

            WHERE r."locationId" = p_location

        ),0)

        +

        COALESCE((

            SELECT SUM("amount")

            FROM "R12ExpenseReversalRegister"

            WHERE "locationId" = p_location

              AND "method" = 'PETTY_CASH'

        ),0);

$$;

-- ==========================================================
-- GOVERNANCE REQUEST VALIDATION
-- ==========================================================

CREATE FUNCTION r12_expense_governance_request_guard()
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

        RAISE EXCEPTION 'Active financial location required';

    END IF;

    NEW."createdAt" := CURRENT_TIMESTAMP;

    IF NEW."kind" = 'EXPENSE_REVERSAL' THEN

        IF NOT EXISTS (

            SELECT 1

            FROM "R12ExpenseRequest" e

            JOIN "R12ExpensePosting" p
                ON p."requestId" = e."id"

            WHERE e."id" = NEW."expenseId"

              AND e."locationId" = NEW."locationId"

              AND e."kind" = 'EXPENSE'

        ) THEN

            RAISE EXCEPTION
                'Reversal requires a posted operating expense at this location';

        END IF;

    ELSIF NEW."kind" = 'VARIANCE_REVIEW' THEN

        IF NOT EXISTS (

            SELECT 1

            FROM "R12PettyCashCount"

            WHERE "id" = NEW."countId"

              AND "locationId" = NEW."locationId"

        ) THEN

            RAISE EXCEPTION
                'Cash count location mismatch';

        END IF;

    ELSIF NEW."kind" = 'BUDGET' THEN

        IF NEW."monthStart" <
            date_trunc('month',NEW."createdAt")::DATE THEN

            RAISE EXCEPTION
                'Historical budget creation prohibited';

        END IF;

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_expense_governance_request_guard_trigger

BEFORE INSERT ON "R12ExpenseGovernanceRequest"

FOR EACH ROW

EXECUTE FUNCTION r12_expense_governance_request_guard();

-- ==========================================================
-- INDEPENDENT GOVERNANCE APPROVAL AND POSTING
-- ==========================================================

CREATE FUNCTION r12_expense_governance_action_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    g "R12ExpenseGovernanceRequest"%ROWTYPE;

    d "R12ExpenseGovernanceAction"%ROWTYPE;

    v_spent NUMERIC;

    v_counter UUID;

BEGIN

    SELECT *
    INTO STRICT g

    FROM "R12ExpenseGovernanceRequest"

    WHERE "id" = NEW."proposalId"

    FOR UPDATE;

    NEW."createdAt" := CURRENT_TIMESTAMP;

    IF NEW."stage" = 'DECISION' THEN

        IF NEW."actorId" = g."requestedById" THEN

            RAISE EXCEPTION
                'Independent governance approval required';

        END IF;

        IF g."kind" = 'VARIANCE_REVIEW' THEN

            SELECT "countedById"
            INTO STRICT v_counter

            FROM "R12PettyCashCount"

            WHERE "id" = g."countId";

            IF NEW."actorId" = v_counter THEN

                RAISE EXCEPTION
                    'Cash counter cannot approve their own variance review';

            END IF;

        END IF;

        RETURN NEW;

    END IF;

    SELECT *

    INTO STRICT d

    FROM "R12ExpenseGovernanceAction"

    WHERE "proposalId" = g."id"

      AND "stage" = 'DECISION';

    IF d."decision" <> 'APPROVED' THEN

        RAISE EXCEPTION
            'Approved governance proposal required';

    END IF;

    IF NEW."actorId" = d."actorId" THEN

        RAISE EXCEPTION
            'Independent governance posting required';

    END IF;

    IF NOT EXISTS (

        SELECT 1 FROM "Location"

        WHERE "id" = g."locationId"

          AND "active" = true

    ) THEN

        RAISE EXCEPTION 'Inactive governance location';

    END IF;

    PERFORM r12_expense_assert_period_open(
        g."locationId",
        NEW."createdAt"
    );

    PERFORM r12_expense_serialize_location(
        g."locationId"
    );

    IF g."kind" = 'EXPENSE_REVERSAL' THEN

        IF EXISTS (

            SELECT 1

            FROM "R12ExpenseReversalRegister"

            WHERE "expenseId" = g."expenseId"

        ) THEN

            RAISE EXCEPTION
                'Expense already reversed';

        END IF;

        IF EXISTS (

            SELECT 1

            FROM "R12ExpenseReversalRegister"

            WHERE lower(trim("postingReference")) =
                  lower(trim(NEW."documentReference"))

        ) THEN

            RAISE EXCEPTION
                'Recovery evidence reference already used';

        END IF;

    ELSIF g."kind" = 'VARIANCE_REVIEW' THEN

        IF EXISTS (

            SELECT 1

            FROM "R12ExpenseGovernanceRegister"

            WHERE "kind" = 'VARIANCE_REVIEW'

              AND "countId" = g."countId"

              AND "status" = 'POSTED'

        ) THEN

            RAISE EXCEPTION
                'Variance review already recorded';

        END IF;

    ELSIF g."kind" = 'BUDGET' THEN

        IF g."monthStart" <
            date_trunc('month',NEW."createdAt")::DATE THEN

            RAISE EXCEPTION
                'Cannot activate a historical budget';

        END IF;

        IF EXISTS (

            SELECT 1

            FROM "R12ExpenseBudgetRegister"

            WHERE "locationId" = g."locationId"

              AND "monthStart" = g."monthStart"

              AND "category" = g."category"

        ) THEN

            RAISE EXCEPTION
                'An approved budget already exists for this category and month';

        END IF;

        SELECT COALESCE(SUM("netExpense"),0)

        INTO v_spent

        FROM "R12ExpenseMonthlyRegister"

        WHERE "locationId" = g."locationId"

          AND "monthStart" = g."monthStart"

          AND "category" = g."category";

        IF v_spent > g."amount" THEN

            RAISE EXCEPTION
                'Budget cannot be below already posted net expenditure';

        END IF;

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_expense_governance_action_guard_trigger

BEFORE INSERT ON "R12ExpenseGovernanceAction"

FOR EACH ROW

EXECUTE FUNCTION r12_expense_governance_action_guard();

-- ==========================================================
-- SECOND APPROVAL INTEGRITY
-- ==========================================================

CREATE FUNCTION r12_expense_second_approval_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    e "R12ExpenseRequest"%ROWTYPE;

    d "R12ExpenseDecision"%ROWTYPE;

BEGIN

    SELECT *
    INTO STRICT e

    FROM "R12ExpenseRequest"

    WHERE "id" = NEW."expenseId"

    FOR UPDATE;

    SELECT *
    INTO STRICT d

    FROM "R12ExpenseDecision"

    WHERE "requestId" = e."id";

    IF e."kind" <> 'EXPENSE'
       OR d."decision" <> 'APPROVED' THEN

        RAISE EXCEPTION
            'Approved expense required for additional approval';

    END IF;

    IF NEW."approvedById" = e."requestedById"

       OR NEW."approvedById" = d."decidedById" THEN

        RAISE EXCEPTION
            'Additional approver must be independent';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM "R12ExpensePosting"

        WHERE "requestId" = e."id"

    ) THEN

        RAISE EXCEPTION
            'Posted expenses cannot receive retrospective approval';

    END IF;

    NEW."createdAt" := CURRENT_TIMESTAMP;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_expense_second_approval_guard_trigger

BEFORE INSERT ON "R12ExpenseSecondApproval"

FOR EACH ROW

EXECUTE FUNCTION r12_expense_second_approval_guard();

-- ==========================================================
-- MONTHLY BUDGET AND APPROVAL ENFORCEMENT
-- ==========================================================

CREATE FUNCTION r12_expense_budget_posting_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    e "R12ExpenseRequest"%ROWTYPE;

    b RECORD;

    v_spent NUMERIC;

    v_second UUID;

BEGIN

    SELECT *

    INTO STRICT e

    FROM "R12ExpenseRequest"

    WHERE "id" = NEW."requestId";

    IF e."kind" <> 'EXPENSE' THEN

        RETURN NEW;

    END IF;

    SELECT *

    INTO b

    FROM "R12ExpenseBudgetRegister"

    WHERE "locationId" = e."locationId"

      AND "category" = e."category"

      AND "monthStart" =
          date_trunc('month',NEW."createdAt")::DATE;

    IF NOT FOUND THEN

        RETURN NEW;

    END IF;

    SELECT COALESCE(SUM("netExpense"),0)

    INTO v_spent

    FROM "R12ExpenseMonthlyRegister"

    WHERE "locationId" = e."locationId"

      AND "category" = e."category"

      AND "monthStart" = b."monthStart";

    IF v_spent + e."amount" > b."budgetAmount" THEN

        RAISE EXCEPTION
            'Expense exceeds configured monthly budget';

    END IF;

    IF e."amount" > b."approvalThreshold" THEN

        SELECT "approvedById"

        INTO v_second

        FROM "R12ExpenseSecondApproval"

        WHERE "expenseId" = e."id";

        IF v_second IS NULL THEN

            RAISE EXCEPTION
                'Additional independent approval required';

        END IF;

        IF NEW."postedById" = v_second THEN

            RAISE EXCEPTION
                'Additional approver cannot post the same expense';

        END IF;

    END IF;

    RETURN NEW;

END;
$$;

-- Alphabetical ordering runs this after the existing
-- location serialization and financial-period guard.

CREATE TRIGGER r12_z_expense_budget_posting_guard

BEFORE INSERT ON "R12ExpensePosting"

FOR EACH ROW

EXECUTE FUNCTION r12_expense_budget_posting_guard();

-- ==========================================================
-- CONSOLIDATED LOCATION SUMMARY
-- ==========================================================

CREATE OR REPLACE VIEW "R12ExpenseLocationSummary" AS

SELECT

    l."id" AS "locationId",

    COALESCE(SUM(r."recognizedExpense"),0)
        - COALESCE((

            SELECT SUM(x."amount")

            FROM "R12ExpenseReversalRegister" x

            WHERE x."locationId" = l."id"

        ),0) AS "totalExpenses",

    r12_petty_cash_balance(l."id")
        AS "pettyCashBalance",

    COALESCE(SUM(r."amount") FILTER (

        WHERE r."status" = 'POSTED'

          AND r."kind" = 'PETTY_CASH_FUNDING'

    ),0) AS "totalFunding",

    COALESCE(SUM(r."amount") FILTER (

        WHERE r."status" = 'POSTED'

          AND r."kind" = 'PETTY_CASH_RETURN'

    ),0) AS "totalCashReturned",

    COALESCE(SUM(r."amount") FILTER (

        WHERE r."status" = 'POSTED'

          AND r."kind" = 'EXPENSE'

          AND r."method" = 'PETTY_CASH'

    ),0)

        - COALESCE((

            SELECT SUM(x."amount")

            FROM "R12ExpenseReversalRegister" x

            WHERE x."locationId" = l."id"

              AND x."method" = 'PETTY_CASH'

        ),0) AS "pettyCashExpenses",

    COUNT(*) FILTER (

        WHERE r."status" = 'PENDING'

    ) AS "pendingRequests",

    COUNT(*) FILTER (

        WHERE r."status" = 'APPROVED'

    ) AS "approvedUnpostedRequests",

    COALESCE(SUM(r."recognizedExpense"),0)
        AS "grossExpenses",

    COALESCE((

        SELECT SUM(x."amount")

        FROM "R12ExpenseReversalRegister" x

        WHERE x."locationId" = l."id"

    ),0) AS "expenseReversals"

FROM "Location" l

LEFT JOIN "R12ExpenseRegister" r
    ON r."locationId" = l."id"

GROUP BY l."id";

COMMIT;