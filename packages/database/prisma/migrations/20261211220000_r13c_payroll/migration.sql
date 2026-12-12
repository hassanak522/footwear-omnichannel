BEGIN;

CREATE TABLE "HrSalaryStructure" (
 "id" UUID PRIMARY KEY,
 "employeeId" UUID NOT NULL REFERENCES "HrEmployee"("id"),
 "effectiveFrom" DATE NOT NULL,
 "currency" TEXT NOT NULL DEFAULT 'PKR'
  CHECK ("currency"='PKR'),
 "basicPaisa" BIGINT NOT NULL
  CHECK ("basicPaisa">0),
 "overtimeRatePaisa" BIGINT NOT NULL DEFAULT 0
  CHECK ("overtimeRatePaisa">=0),
 "reason" TEXT NOT NULL
  CHECK (length("reason") BETWEEN 5 AND 1000),
 "createdById" UUID NOT NULL REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "HrSalaryStructure_employeeId_effectiveFrom_key"
 ON "HrSalaryStructure"("employeeId","effectiveFrom");

CREATE TABLE "HrSalaryComponent" (
 "id" UUID PRIMARY KEY,
 "structureId" UUID NOT NULL
  REFERENCES "HrSalaryStructure"("id"),
 "code" TEXT NOT NULL
  CHECK ("code" ~ '^[A-Z][A-Z0-9_]{1,39}$'),
 "name" TEXT NOT NULL,
 "amountPaisa" BIGINT NOT NULL
  CHECK ("amountPaisa">=0),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "HrSalaryComponent_structureId_code_key"
 ON "HrSalaryComponent"("structureId","code");

CREATE TABLE "HrPayrollPeriod" (
 "id" UUID PRIMARY KEY,
 "year" INTEGER NOT NULL CHECK ("year" BETWEEN 2000 AND 2100),
 "month" INTEGER NOT NULL CHECK ("month" BETWEEN 1 AND 12),
 "startsOn" DATE NOT NULL,
 "endsOn" DATE NOT NULL,
 "createdById" UUID NOT NULL REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

 CHECK ("startsOn"=make_date("year","month",1)),
 CHECK (
  "endsOn"=(
   "startsOn"+INTERVAL '1 month'-INTERVAL '1 day'
  )::date
 )
);

CREATE UNIQUE INDEX "HrPayrollPeriod_year_month_key"
 ON "HrPayrollPeriod"("year","month");

CREATE TABLE "HrPayrollAdjustment" (
 "id" UUID PRIMARY KEY,
 "employeeId" UUID NOT NULL REFERENCES "HrEmployee"("id"),
 "periodId" UUID NOT NULL REFERENCES "HrPayrollPeriod"("id"),
 "kind" TEXT NOT NULL
  CHECK ("kind" IN ('EARNING','DEDUCTION')),
 "code" TEXT NOT NULL
  CHECK ("code" ~ '^[A-Z][A-Z0-9_]{1,39}$'),
 "description" TEXT NOT NULL
  CHECK (length("description") BETWEEN 5 AND 1000),
 "amountPaisa" BIGINT NOT NULL
  CHECK ("amountPaisa">0),
 "sourceReference" TEXT NOT NULL
  CHECK (length("sourceReference") BETWEEN 1 AND 200),
 "requestedById" UUID NOT NULL REFERENCES "User"("id"),
 "approvedById" UUID NOT NULL REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

 CHECK ("requestedById"<>"approvedById")
);

CREATE UNIQUE INDEX "HrPayrollAdjustment_employeeId_periodId_sourceReference_key"
 ON "HrPayrollAdjustment"(
  "employeeId","periodId","sourceReference"
 );

CREATE TABLE "HrPayrollRun" (
 "id" UUID PRIMARY KEY,
 "periodId" UUID NOT NULL REFERENCES "HrPayrollPeriod"("id"),
 "version" INTEGER NOT NULL CHECK ("version">0),
 "status" TEXT NOT NULL DEFAULT 'DRAFT'
  CHECK ("status"='DRAFT'),
 "calculationPolicy" JSONB NOT NULL
  CHECK (jsonb_typeof("calculationPolicy")='object'),
 "calculatedById" UUID NOT NULL REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "HrPayrollRun_periodId_version_key"
 ON "HrPayrollRun"("periodId","version");

CREATE TABLE "HrPayrollEmployee" (
 "id" UUID PRIMARY KEY,
 "runId" UUID NOT NULL REFERENCES "HrPayrollRun"("id"),
 "employeeId" UUID NOT NULL REFERENCES "HrEmployee"("id"),
 "structureId" UUID NOT NULL REFERENCES "HrSalaryStructure"("id"),
 "locationId" UUID NOT NULL REFERENCES "Location"("id"),
 "employeeNumber" TEXT NOT NULL,
 "employeeName" TEXT NOT NULL,
 "currency" TEXT NOT NULL DEFAULT 'PKR'
  CHECK ("currency"='PKR'),
 "basicPaisa" BIGINT NOT NULL CHECK ("basicPaisa">=0),
 "grossPaisa" BIGINT NOT NULL CHECK ("grossPaisa">=0),
 "deductionPaisa" BIGINT NOT NULL CHECK ("deductionPaisa">=0),
 "netPaisa" BIGINT NOT NULL CHECK ("netPaisa">=0),
 "attendanceSnapshot" JSONB NOT NULL,
 "calculationSnapshot" JSONB NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

 CHECK ("grossPaisa">="basicPaisa"),
 CHECK ("netPaisa"="grossPaisa"-"deductionPaisa"),
 CHECK (jsonb_typeof("attendanceSnapshot")='object'),
 CHECK (jsonb_typeof("calculationSnapshot")='object')
);

CREATE UNIQUE INDEX "HrPayrollEmployee_runId_employeeId_key"
 ON "HrPayrollEmployee"("runId","employeeId");

CREATE INDEX "HrPayrollEmployee_locationId_runId_idx"
 ON "HrPayrollEmployee"("locationId","runId");

CREATE TABLE "HrPayrollLine" (
 "id" UUID PRIMARY KEY,
 "payrollEmployeeId" UUID NOT NULL
  REFERENCES "HrPayrollEmployee"("id"),
 "kind" TEXT NOT NULL
  CHECK ("kind" IN ('EARNING','DEDUCTION')),
 "code" TEXT NOT NULL
  CHECK ("code" ~ '^[A-Z][A-Z0-9_]{1,39}$'),
 "description" TEXT NOT NULL,
 "amountPaisa" BIGINT NOT NULL CHECK ("amountPaisa">=0),
 "sourceReference" TEXT NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "HrPayrollLine_payrollEmployeeId_sourceReference_key"
 ON "HrPayrollLine"("payrollEmployeeId","sourceReference");

-- Preserve original compensation and calculation history.

CREATE FUNCTION r13c_immutable_payroll()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'Payroll history is immutable';
END;
$$;

DO $$
DECLARE
 table_name TEXT;
BEGIN
 FOREACH table_name IN ARRAY ARRAY[
  'HrSalaryStructure',
  'HrSalaryComponent',
  'HrPayrollAdjustment',
  'HrPayrollPeriod',
  'HrPayrollRun',
  'HrPayrollEmployee',
  'HrPayrollLine'
 ]
 LOOP
  EXECUTE format(
   'CREATE TRIGGER r13c_immutable_history
    BEFORE UPDATE OR DELETE ON %I
    FOR EACH ROW EXECUTE FUNCTION
    r13c_immutable_payroll()',
   table_name
  );
 END LOOP;
END;
$$;

-- A payroll snapshot cannot reference another
-- employee's compensation structure.

CREATE FUNCTION r13c_payroll_employee_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 salary_employee UUID;
BEGIN
 SELECT "employeeId"
 INTO STRICT salary_employee
 FROM "HrSalaryStructure"
 WHERE id=NEW."structureId";

 IF salary_employee<>NEW."employeeId" THEN
  RAISE EXCEPTION 'Salary structure employee mismatch';
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13c_payroll_employee_integrity
 BEFORE INSERT ON "HrPayrollEmployee"
 FOR EACH ROW EXECUTE FUNCTION
 r13c_payroll_employee_guard();

-- Validate gross-to-net arithmetic against line items
-- at transaction completion.

CREATE FUNCTION r13c_validate_payroll_lines()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 employee_key UUID;
 employee_row "HrPayrollEmployee"%ROWTYPE;
 earnings NUMERIC;
 deductions NUMERIC;
BEGIN
 IF TG_TABLE_NAME='HrPayrollEmployee' THEN
  employee_key:=NEW.id;
 ELSE
  employee_key:=NEW."payrollEmployeeId";
 END IF;

 SELECT * INTO STRICT employee_row
 FROM "HrPayrollEmployee"
 WHERE id=employee_key;

 SELECT
  COALESCE(SUM("amountPaisa")
   FILTER (WHERE kind='EARNING'),0),
  COALESCE(SUM("amountPaisa")
   FILTER (WHERE kind='DEDUCTION'),0)
 INTO earnings,deductions
 FROM "HrPayrollLine"
 WHERE "payrollEmployeeId"=employee_key;

 IF earnings<>employee_row."grossPaisa"
  OR deductions<>employee_row."deductionPaisa"
 THEN
  RAISE EXCEPTION 'Payroll line totals do not reconcile';
 END IF;

 RETURN NEW;
END;
$$;

CREATE CONSTRAINT TRIGGER r13c_employee_line_totals
 AFTER INSERT ON "HrPayrollEmployee"
 DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION
 r13c_validate_payroll_lines();

CREATE CONSTRAINT TRIGGER r13c_line_totals
 AFTER INSERT ON "HrPayrollLine"
 DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION
 r13c_validate_payroll_lines();



CREATE TABLE "HrPayrollAdjustmentRequest" (
 "id" UUID PRIMARY KEY,
 "employeeId" UUID NOT NULL REFERENCES "HrEmployee"("id"),
 "periodId" UUID NOT NULL REFERENCES "HrPayrollPeriod"("id"),
 "kind" TEXT NOT NULL
  CHECK ("kind" IN ('EARNING','DEDUCTION')),
 "code" TEXT NOT NULL
  CHECK ("code" ~ '^[A-Z][A-Z0-9_]{1,39}$'),
 "description" TEXT NOT NULL
  CHECK (length("description") BETWEEN 5 AND 1000),
 "amountPaisa" BIGINT NOT NULL
  CHECK ("amountPaisa">0),
 "sourceReference" TEXT NOT NULL
  CHECK (length("sourceReference") BETWEEN 1 AND 200),
 "requestedById" UUID NOT NULL REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "HrPayrollAdjustmentRequest_periodId_employeeId_idx"
 ON "HrPayrollAdjustmentRequest"("periodId","employeeId");

CREATE TABLE "HrPayrollAdjustmentDecision" (
 "id" UUID PRIMARY KEY,
 "requestId" UUID NOT NULL
  REFERENCES "HrPayrollAdjustmentRequest"("id"),
 "decision" TEXT NOT NULL
  CHECK ("decision" IN ('APPROVED','REJECTED')),
 "reason" TEXT NOT NULL
  CHECK (length("reason") BETWEEN 5 AND 1000),
 "decidedById" UUID NOT NULL REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "HrPayrollAdjustmentDecision_requestId_key"
 ON "HrPayrollAdjustmentDecision"("requestId");

CREATE TABLE "HrSalaryStructureSeal" (
 "structureId" UUID PRIMARY KEY
  REFERENCES "HrSalaryStructure"("id"),
 "sealedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE "HrPayrollRunSeal" (
 "runId" UUID PRIMARY KEY
  REFERENCES "HrPayrollRun"("id"),
 "sealedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

DO $$
DECLARE
 table_name TEXT;
BEGIN
 FOREACH table_name IN ARRAY ARRAY[
  'HrPayrollAdjustmentRequest',
  'HrPayrollAdjustmentDecision',
  'HrSalaryStructureSeal',
  'HrPayrollRunSeal'
 ]
 LOOP
  EXECUTE format(
   'CREATE TRIGGER r13c_immutable_history
    BEFORE UPDATE OR DELETE ON %I
    FOR EACH ROW EXECUTE FUNCTION
    r13c_immutable_payroll()',
   table_name
  );
 END LOOP;
END;
$$;

CREATE FUNCTION r13c_adjustment_decision_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 request_row "HrPayrollAdjustmentRequest"%ROWTYPE;
BEGIN
 SELECT * INTO STRICT request_row
 FROM "HrPayrollAdjustmentRequest"
 WHERE id=NEW."requestId";

 IF request_row."requestedById"=NEW."decidedById" THEN
  RAISE EXCEPTION 'Independent adjustment reviewer required';
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13c_adjustment_decision_integrity
 BEFORE INSERT ON "HrPayrollAdjustmentDecision"
 FOR EACH ROW EXECUTE FUNCTION
 r13c_adjustment_decision_guard();

CREATE FUNCTION r13c_adjustment_authorization_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS (
  SELECT 1
  FROM "HrPayrollAdjustmentRequest" r
  JOIN "HrPayrollAdjustmentDecision" d
   ON d."requestId"=r.id
  WHERE d."decision"='APPROVED'
   AND r."employeeId"=NEW."employeeId"
   AND r."periodId"=NEW."periodId"
   AND r.kind=NEW.kind
   AND r.code=NEW.code
   AND r.description=NEW.description
   AND r."amountPaisa"=NEW."amountPaisa"
   AND r."sourceReference"=NEW."sourceReference"
   AND r."requestedById"=NEW."requestedById"
   AND d."decidedById"=NEW."approvedById"
 ) THEN
  RAISE EXCEPTION 'Approved adjustment request required';
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13c_adjustment_authorization
 BEFORE INSERT ON "HrPayrollAdjustment"
 FOR EACH ROW EXECUTE FUNCTION
 r13c_adjustment_authorization_guard();

CREATE FUNCTION r13c_salary_component_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM 1 FROM "HrSalaryStructure"
 WHERE id=NEW."structureId" FOR UPDATE;

 IF EXISTS (
  SELECT 1 FROM "HrSalaryStructureSeal"
  WHERE "structureId"=NEW."structureId"
 ) THEN
  RAISE EXCEPTION 'Salary structure already sealed';
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13c_salary_component_integrity
 BEFORE INSERT ON "HrSalaryComponent"
 FOR EACH ROW EXECUTE FUNCTION
 r13c_salary_component_guard();

CREATE FUNCTION r13c_payroll_child_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 run_key UUID;
BEGIN
 IF TG_TABLE_NAME='HrPayrollEmployee' THEN
  run_key:=NEW."runId";
 ELSE
  SELECT "runId" INTO STRICT run_key
  FROM "HrPayrollEmployee"
  WHERE id=NEW."payrollEmployeeId";
 END IF;

 PERFORM 1 FROM "HrPayrollRun"
 WHERE id=run_key FOR UPDATE;

 IF EXISTS (
  SELECT 1 FROM "HrPayrollRunSeal"
  WHERE "runId"=run_key
 ) THEN
  RAISE EXCEPTION 'Payroll calculation already sealed';
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13c_payroll_employee_seal_guard
 BEFORE INSERT ON "HrPayrollEmployee"
 FOR EACH ROW EXECUTE FUNCTION
 r13c_payroll_child_guard();

CREATE TRIGGER r13c_payroll_line_seal_guard
 BEFORE INSERT ON "HrPayrollLine"
 FOR EACH ROW EXECUTE FUNCTION
 r13c_payroll_child_guard();

CREATE FUNCTION r13c_require_salary_seal()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS (
  SELECT 1 FROM "HrSalaryStructureSeal"
  WHERE "structureId"=NEW.id
 ) THEN
  RAISE EXCEPTION 'Salary structure must be sealed';
 END IF;

 RETURN NEW;
END;
$$;

CREATE CONSTRAINT TRIGGER r13c_salary_seal_required
 AFTER INSERT ON "HrSalaryStructure"
 DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION
 r13c_require_salary_seal();

CREATE FUNCTION r13c_require_run_seal()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS (
  SELECT 1 FROM "HrPayrollRunSeal"
  WHERE "runId"=NEW.id
 ) THEN
  RAISE EXCEPTION 'Payroll run must be sealed';
 END IF;

 RETURN NEW;
END;
$$;

CREATE CONSTRAINT TRIGGER r13c_run_seal_required
 AFTER INSERT ON "HrPayrollRun"
 DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION
 r13c_require_run_seal();



CREATE TABLE "HrPayrollPolicy" (
 "id" UUID PRIMARY KEY,
 "code" TEXT NOT NULL
  CHECK ("code" ~ '^[A-Z][A-Z0-9_]{1,39}$'),
 "name" TEXT NOT NULL,
 "category" TEXT NOT NULL CHECK (
  "category" IN (
   'INCOME_TAX',
   'EOBI',
   'SESSI',
   'PROVIDENT_FUND',
   'GRATUITY',
   'MINIMUM_WAGE',
   'OVERTIME',
   'COMMISSION',
   'PRORATION',
   'LEAVE_ENCASHMENT'
  )
 ),
 "effectiveFrom" DATE NOT NULL,
 "configuration" JSONB NOT NULL
  CHECK (jsonb_typeof("configuration")='object'),
 "authorityReference" TEXT NOT NULL
  CHECK (length("authorityReference") BETWEEN 5 AND 2000),
 "reason" TEXT NOT NULL
  CHECK (length("reason") BETWEEN 5 AND 1000),
 "createdById" UUID NOT NULL REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "HrPayrollPolicy_code_effectiveFrom_idx"
 ON "HrPayrollPolicy"("code","effectiveFrom");

CREATE TABLE "HrPayrollPolicyDecision" (
 "id" UUID PRIMARY KEY,
 "policyId" UUID NOT NULL REFERENCES "HrPayrollPolicy"("id"),
 "decision" TEXT NOT NULL
  CHECK ("decision" IN ('APPROVED','REJECTED')),
 "reason" TEXT NOT NULL
  CHECK (length("reason") BETWEEN 5 AND 1000),
 "decidedById" UUID NOT NULL REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "HrPayrollPolicyDecision_policyId_key"
 ON "HrPayrollPolicyDecision"("policyId");

CREATE TABLE "HrPayrollCreditAgreement" (
 "id" UUID PRIMARY KEY,
 "employeeId" UUID NOT NULL REFERENCES "HrEmployee"("id"),
 "kind" TEXT NOT NULL
  CHECK ("kind" IN ('LOAN','SALARY_ADVANCE')),
 "principalPaisa" BIGINT NOT NULL
  CHECK ("principalPaisa">0),
 "installments" INTEGER NOT NULL
  CHECK ("installments" BETWEEN 1 AND 120),
 "firstRecoveryMonth" DATE NOT NULL
  CHECK (EXTRACT(DAY FROM "firstRecoveryMonth")=1),
 "reason" TEXT NOT NULL
  CHECK (length("reason") BETWEEN 5 AND 1000),
 "createdById" UUID NOT NULL REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

 CHECK ("principalPaisa">="installments")
);

CREATE INDEX "HrPayrollCreditAgreement_employeeId_createdAt_idx"
 ON "HrPayrollCreditAgreement"("employeeId","createdAt");

CREATE TABLE "HrPayrollCreditDecision" (
 "id" UUID PRIMARY KEY,
 "agreementId" UUID NOT NULL
  REFERENCES "HrPayrollCreditAgreement"("id"),
 "decision" TEXT NOT NULL
  CHECK ("decision" IN ('APPROVED','REJECTED')),
 "reason" TEXT NOT NULL
  CHECK (length("reason") BETWEEN 5 AND 1000),
 "decidedById" UUID NOT NULL REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "HrPayrollCreditDecision_agreementId_key"
 ON "HrPayrollCreditDecision"("agreementId");

CREATE TABLE "HrPayrollCreditInstallment" (
 "id" UUID PRIMARY KEY,
 "agreementId" UUID NOT NULL
  REFERENCES "HrPayrollCreditAgreement"("id"),
 "periodId" UUID NOT NULL REFERENCES "HrPayrollPeriod"("id"),
 "sequence" INTEGER NOT NULL CHECK ("sequence">0),
 "amountPaisa" BIGINT NOT NULL CHECK ("amountPaisa">0),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "HrPayrollCreditInstallment_agreementId_sequence_key"
 ON "HrPayrollCreditInstallment"("agreementId","sequence");

CREATE UNIQUE INDEX "HrPayrollCreditInstallment_agreementId_periodId_key"
 ON "HrPayrollCreditInstallment"("agreementId","periodId");

CREATE TABLE "HrPayrollCommissionAssignment" (
 "id" UUID PRIMARY KEY,
 "saleId" UUID NOT NULL REFERENCES "PosSale"("id"),
 "employeeId" UUID NOT NULL REFERENCES "HrEmployee"("id"),
 "locationId" UUID NOT NULL REFERENCES "Location"("id"),
 "reason" TEXT NOT NULL
  CHECK (length("reason") BETWEEN 5 AND 1000),
 "recordedById" UUID NOT NULL REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "HrPayrollCommissionAssignment_saleId_key"
 ON "HrPayrollCommissionAssignment"("saleId");

CREATE INDEX "HrPayrollCommissionAssignment_employeeId_locationId_idx"
 ON "HrPayrollCommissionAssignment"("employeeId","locationId");

CREATE TABLE "HrPayrollSettlementCase" (
 "id" UUID PRIMARY KEY,
 "employeeId" UUID NOT NULL REFERENCES "HrEmployee"("id"),
 "employmentChangeId" UUID NOT NULL
  REFERENCES "HrEmploymentChange"("id"),
 "effectiveDate" DATE NOT NULL,
 "reason" TEXT NOT NULL
  CHECK (length("reason") BETWEEN 5 AND 1000),
 "createdById" UUID NOT NULL REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "HrPayrollSettlementCase_employmentChangeId_key"
 ON "HrPayrollSettlementCase"("employmentChangeId");

CREATE INDEX "HrPayrollSettlementCase_employeeId_effectiveDate_idx"
 ON "HrPayrollSettlementCase"("employeeId","effectiveDate");

-- Preserve policy, credit and attribution history.

DO $$
DECLARE
 table_name TEXT;
BEGIN
 FOREACH table_name IN ARRAY ARRAY[
  'HrPayrollPolicy',
  'HrPayrollPolicyDecision',
  'HrPayrollCreditAgreement',
  'HrPayrollCreditDecision',
  'HrPayrollCreditInstallment',
  'HrPayrollCommissionAssignment',
  'HrPayrollSettlementCase'
 ]
 LOOP
  EXECUTE format(
   'CREATE TRIGGER r13c_immutable_history
    BEFORE UPDATE OR DELETE ON %I
    FOR EACH ROW EXECUTE FUNCTION
    r13c_immutable_payroll()',
   table_name
  );
 END LOOP;
END;
$$;

-- Serialize payroll input and snapshot construction.

CREATE TABLE "HrPayrollWriteGuard" (
 "id" INTEGER PRIMARY KEY CHECK ("id"=1),
 "version" BIGINT NOT NULL DEFAULT 0
);

INSERT INTO "HrPayrollWriteGuard"("id","version")
 VALUES (1,0);

CREATE FUNCTION r13c_serialize_payroll_write()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 UPDATE "HrPayrollWriteGuard"
 SET version=version+1
 WHERE id=1;

 IF NOT FOUND THEN
  RAISE EXCEPTION 'Payroll write guard unavailable';
 END IF;

 RETURN NEW;
END;
$$;

DO $$
DECLARE
 table_name TEXT;
BEGIN
 FOREACH table_name IN ARRAY ARRAY[
  'HrSalaryStructure',
  'HrSalaryComponent',
  'HrSalaryStructureSeal',
  'HrPayrollAdjustmentRequest',
  'HrPayrollAdjustmentDecision',
  'HrPayrollAdjustment',
  'HrPayrollPeriod',
  'HrPayrollRun',
  'HrPayrollEmployee',
  'HrPayrollLine',
  'HrPayrollRunSeal',
  'HrPayrollPolicy',
  'HrPayrollPolicyDecision',
  'HrPayrollCreditAgreement',
  'HrPayrollCreditDecision',
  'HrPayrollCreditInstallment',
  'HrPayrollCommissionAssignment',
  'HrPayrollSettlementCase'
 ]
 LOOP
  EXECUTE format(
   'CREATE TRIGGER a_r13c_serialize_write
    BEFORE INSERT ON %I
    FOR EACH ROW EXECUTE FUNCTION
    r13c_serialize_payroll_write()',
   table_name
  );
 END LOOP;
END;
$$;

CREATE FUNCTION r13c_policy_decision_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 p "HrPayrollPolicy"%ROWTYPE;
BEGIN
 SELECT * INTO STRICT p
 FROM "HrPayrollPolicy"
 WHERE id=NEW."policyId";

 IF p."createdById"=NEW."decidedById" THEN
  RAISE EXCEPTION 'Independent policy reviewer required';
 END IF;

 IF NEW.decision='APPROVED' AND EXISTS (
  SELECT 1
  FROM "HrPayrollPolicy" other
  JOIN "HrPayrollPolicyDecision" d
   ON d."policyId"=other.id
  WHERE other.code=p.code
   AND other."effectiveFrom"=p."effectiveFrom"
   AND d.decision='APPROVED'
 ) THEN
  RAISE EXCEPTION 'Conflicting approved payroll policy';
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13c_policy_decision_integrity
 BEFORE INSERT ON "HrPayrollPolicyDecision"
 FOR EACH ROW EXECUTE FUNCTION
 r13c_policy_decision_guard();

CREATE FUNCTION r13c_credit_decision_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 a "HrPayrollCreditAgreement"%ROWTYPE;
BEGIN
 SELECT * INTO STRICT a
 FROM "HrPayrollCreditAgreement"
 WHERE id=NEW."agreementId";

 IF a."createdById"=NEW."decidedById" THEN
  RAISE EXCEPTION 'Independent credit reviewer required';
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13c_credit_decision_integrity
 BEFORE INSERT ON "HrPayrollCreditDecision"
 FOR EACH ROW EXECUTE FUNCTION
 r13c_credit_decision_guard();

-- Credit approval is authorization to plan a schedule,
-- not evidence of a disbursed loan.

CREATE FUNCTION r13c_credit_installment_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 a "HrPayrollCreditAgreement"%ROWTYPE;
 p "HrPayrollPeriod"%ROWTYPE;
 expected_amount BIGINT;
BEGIN
 SELECT * INTO STRICT a
 FROM "HrPayrollCreditAgreement"
 WHERE id=NEW."agreementId";

 SELECT * INTO STRICT p
 FROM "HrPayrollPeriod"
 WHERE id=NEW."periodId";

 IF NOT EXISTS (
  SELECT 1 FROM "HrPayrollCreditDecision"
  WHERE "agreementId"=a.id
   AND decision='APPROVED'
 ) THEN
  RAISE EXCEPTION 'Approved credit agreement required';
 END IF;

 IF NEW.sequence>a.installments THEN
  RAISE EXCEPTION 'Invalid installment sequence';
 END IF;

 IF p."startsOn"<>(
  a."firstRecoveryMonth"+
  make_interval(months=>NEW.sequence-1)
 )::date THEN
  RAISE EXCEPTION 'Installment month mismatch';
 END IF;

 expected_amount:=a."principalPaisa"/a.installments;

 IF NEW.sequence=a.installments THEN
  expected_amount:=expected_amount+
   (a."principalPaisa"%a.installments);
 END IF;

 IF NEW."amountPaisa"<>expected_amount THEN
  RAISE EXCEPTION 'Installment amount mismatch';
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13c_credit_installment_integrity
 BEFORE INSERT ON "HrPayrollCreditInstallment"
 FOR EACH ROW EXECUTE FUNCTION
 r13c_credit_installment_guard();

CREATE FUNCTION r13c_credit_schedule_totals()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 a "HrPayrollCreditAgreement"%ROWTYPE;
 installment_count INTEGER;
 installment_total NUMERIC;
BEGIN
 IF NEW.decision<>'APPROVED' THEN
  RETURN NEW;
 END IF;

 SELECT * INTO STRICT a
 FROM "HrPayrollCreditAgreement"
 WHERE id=NEW."agreementId";

 SELECT COUNT(*)::integer,
  COALESCE(SUM("amountPaisa"),0)
 INTO installment_count,installment_total
 FROM "HrPayrollCreditInstallment"
 WHERE "agreementId"=a.id;

 IF installment_count<>a.installments
  OR installment_total<>a."principalPaisa"
 THEN
  RAISE EXCEPTION 'Credit repayment schedule incomplete';
 END IF;

 RETURN NEW;
END;
$$;

CREATE CONSTRAINT TRIGGER r13c_credit_schedule_required
 AFTER INSERT ON "HrPayrollCreditDecision"
 DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION
 r13c_credit_schedule_totals();

-- Explicit sales attribution, separate from cashier identity.

CREATE FUNCTION r13c_commission_assignment_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 s "PosSale"%ROWTYPE;
 assignment_location UUID;
 assignment_status TEXT;
BEGIN
 SELECT * INTO STRICT s
 FROM "PosSale"
 WHERE id=NEW."saleId";

 IF s."locationId"<>NEW."locationId" THEN
  RAISE EXCEPTION 'Commission workplace mismatch';
 END IF;

 SELECT h."locationId",h."employmentStatus"
 INTO assignment_location,assignment_status
 FROM "HrWorkforceAssignmentEvent" h
 WHERE h."employeeId"=NEW."employeeId"
  AND h."effectiveAt"<=s."soldAt"
 ORDER BY h."effectiveAt" DESC,
  h."createdAt" DESC,h.id DESC
 LIMIT 1;

 IF assignment_location IS NULL
  OR assignment_location<>NEW."locationId"
  OR assignment_status NOT IN ('ACTIVE','PROBATION')
 THEN
  RAISE EXCEPTION 'Salesperson assignment is not verified';
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13c_commission_assignment_integrity
 BEFORE INSERT ON "HrPayrollCommissionAssignment"
 FOR EACH ROW EXECUTE FUNCTION
 r13c_commission_assignment_guard();

-- A settlement case must refer to the same employee
-- as the employment-change evidence.

CREATE FUNCTION r13c_settlement_case_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 employment_employee UUID;
BEGIN
 SELECT "employeeId"
 INTO STRICT employment_employee
 FROM "HrEmploymentChange"
 WHERE id=NEW."employmentChangeId";

 IF employment_employee<>NEW."employeeId" THEN
  RAISE EXCEPTION 'Settlement employee mismatch';
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13c_settlement_case_integrity
 BEFORE INSERT ON "HrPayrollSettlementCase"
 FOR EACH ROW EXECUTE FUNCTION
 r13c_settlement_case_guard();



-- Prevent approved adjustment decisions without
-- their corresponding authorized adjustment record.

CREATE FUNCTION r13c_require_approved_adjustment()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 r "HrPayrollAdjustmentRequest"%ROWTYPE;
BEGIN
 IF NEW.decision<>'APPROVED' THEN
  RETURN NEW;
 END IF;

 SELECT * INTO STRICT r
 FROM "HrPayrollAdjustmentRequest"
 WHERE id=NEW."requestId";

 IF NOT EXISTS (
  SELECT 1
  FROM "HrPayrollAdjustment" a
  WHERE a."employeeId"=r."employeeId"
   AND a."periodId"=r."periodId"
   AND a.kind=r.kind
   AND a.code=r.code
   AND a.description=r.description
   AND a."amountPaisa"=r."amountPaisa"
   AND a."sourceReference"=r."sourceReference"
   AND a."requestedById"=r."requestedById"
   AND a."approvedById"=NEW."decidedById"
 ) THEN
  RAISE EXCEPTION
   'Approved adjustment requires matching execution evidence';
 END IF;

 RETURN NEW;
END;
$$;

CREATE CONSTRAINT TRIGGER r13c_adjustment_execution_required
 AFTER INSERT ON "HrPayrollAdjustmentDecision"
 DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION
 r13c_require_approved_adjustment();

-- Require transaction-local construction of salary
-- components and payroll snapshot children.

CREATE FUNCTION r13c_salary_transaction_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS (
  SELECT 1 FROM "HrSalaryStructure"
  WHERE id=NEW."structureId"
   AND xmin=pg_current_xact_id()::xid
 ) THEN
  RAISE EXCEPTION
   'Salary components must be created with their structure';
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13c_salary_component_transaction
 BEFORE INSERT ON "HrSalaryComponent"
 FOR EACH ROW EXECUTE FUNCTION
 r13c_salary_transaction_guard();

CREATE FUNCTION r13c_snapshot_transaction_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 run_key UUID;
BEGIN
 IF TG_TABLE_NAME='HrPayrollEmployee' THEN
  run_key:=NEW."runId";
 ELSE
  SELECT "runId" INTO STRICT run_key
  FROM "HrPayrollEmployee"
  WHERE id=NEW."payrollEmployeeId";
 END IF;

 IF NOT EXISTS (
  SELECT 1 FROM "HrPayrollRun"
  WHERE id=run_key
   AND xmin=pg_current_xact_id()::xid
 ) THEN
  RAISE EXCEPTION
   'Payroll snapshot must be constructed in one transaction';
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13c_employee_snapshot_transaction
 BEFORE INSERT ON "HrPayrollEmployee"
 FOR EACH ROW EXECUTE FUNCTION
 r13c_snapshot_transaction_guard();

CREATE TRIGGER r13c_line_snapshot_transaction
 BEFORE INSERT ON "HrPayrollLine"
 FOR EACH ROW EXECUTE FUNCTION
 r13c_snapshot_transaction_guard();

COMMIT;
