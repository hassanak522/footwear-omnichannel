BEGIN;

CREATE TABLE "HrProbationReview" (
 "id" UUID PRIMARY KEY,
 "employeeId" UUID NOT NULL REFERENCES "HrEmployee"("id")
 ON DELETE RESTRICT ON UPDATE CASCADE,
 "reviewedById" UUID NOT NULL REFERENCES "User"("id")
 ON DELETE RESTRICT ON UPDATE CASCADE,
 "decision" TEXT NOT NULL CHECK ("decision" IN ('CONFIRMED','EXTENDED')),
 "extensionUntil" DATE,
 "reason" TEXT NOT NULL CHECK (length("reason") BETWEEN 5 AND 1000),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK (("decision"='EXTENDED')=("extensionUntil" IS NOT NULL))
);

CREATE INDEX "HrProbationReview_employeeId_createdAt_idx"
ON "HrProbationReview"("employeeId","createdAt");

CREATE TABLE "HrSecureDocument" (
 "id" UUID PRIMARY KEY,
 "employeeId" UUID NOT NULL REFERENCES "HrEmployee"("id")
 ON DELETE RESTRICT ON UPDATE CASCADE,
 "uploadedById" UUID NOT NULL REFERENCES "User"("id")
 ON DELETE RESTRICT ON UPDATE CASCADE,
 "documentType" TEXT NOT NULL,
 "encryptedContent" TEXT NOT NULL,
 "byteLength" INTEGER NOT NULL CHECK ("byteLength" BETWEEN 1 AND 40000),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "HrSecureDocument_employeeId_createdAt_idx"
ON "HrSecureDocument"("employeeId","createdAt");

CREATE TABLE "HrEmploymentChange" (
 "id" UUID PRIMARY KEY,
 "employeeId" UUID NOT NULL REFERENCES "HrEmployee"("id")
 ON DELETE RESTRICT ON UPDATE CASCADE,
 "actorId" UUID NOT NULL REFERENCES "User"("id")
 ON DELETE RESTRICT ON UPDATE CASCADE,
 "changeType" TEXT NOT NULL CHECK ("changeType" IN (
 'PROMOTION','TRANSFER','PROBATION_CONFIRMATION'
 )),
 "before" JSONB NOT NULL,
 "after" JSONB NOT NULL,
 "reason" TEXT NOT NULL CHECK (length("reason") BETWEEN 5 AND 1000),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "HrEmploymentChange_employeeId_createdAt_idx"
ON "HrEmploymentChange"("employeeId","createdAt");

CREATE FUNCTION r13a_final_immutable()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'Workforce decision history is immutable';
END;
$$;

CREATE TRIGGER r13a_probation_review_immutable
BEFORE UPDATE OR DELETE ON "HrProbationReview"
FOR EACH ROW EXECUTE FUNCTION r13a_final_immutable();

CREATE TRIGGER r13a_employment_change_immutable
BEFORE UPDATE OR DELETE ON "HrEmploymentChange"
FOR EACH ROW EXECUTE FUNCTION r13a_final_immutable();

COMMIT;