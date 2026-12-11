BEGIN;

CREATE TABLE "HrConfidentialProfile" (
 "employeeId" UUID PRIMARY KEY REFERENCES "HrEmployee"("id")
 ON DELETE RESTRICT ON UPDATE CASCADE,
 "encryptedData" TEXT NOT NULL,
 "updatedAt" TIMESTAMP(3) NOT NULL
);

CREATE TABLE "HrVacancy" (
 "id" UUID PRIMARY KEY,
 "locationId" UUID NOT NULL REFERENCES "Location"("id")
 ON DELETE RESTRICT ON UPDATE CASCADE,
 "title" TEXT NOT NULL,
 "openings" INTEGER NOT NULL CHECK ("openings" BETWEEN 1 AND 1000),
 "status" TEXT NOT NULL DEFAULT 'OPEN'
 CHECK ("status" IN ('OPEN','CLOSED','CANCELLED')),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL
);

CREATE INDEX "HrVacancy_locationId_status_idx"
ON "HrVacancy"("locationId","status");

CREATE TABLE "HrCandidate" (
 "id" UUID PRIMARY KEY,
 "vacancyId" UUID NOT NULL REFERENCES "HrVacancy"("id")
 ON DELETE RESTRICT ON UPDATE CASCADE,
 "fullName" TEXT NOT NULL,
 "email" TEXT,
 "phone" TEXT,
 "status" TEXT NOT NULL DEFAULT 'APPLIED'
 CHECK ("status" IN (
 'APPLIED','SHORTLISTED','INTERVIEW','SELECTED',
 'HIRED','REJECTED','WITHDRAWN'
 )),
 "interviewAt" TIMESTAMP(3),
 "employeeId" UUID UNIQUE REFERENCES "HrEmployee"("id")
 ON DELETE RESTRICT ON UPDATE CASCADE,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL,
 CHECK (("status"='HIRED')=("employeeId" IS NOT NULL))
);

CREATE INDEX "HrCandidate_vacancyId_status_idx"
ON "HrCandidate"("vacancyId","status");

CREATE TABLE "HrLifecycleTask" (
 "id" UUID PRIMARY KEY,
 "employeeId" UUID NOT NULL REFERENCES "HrEmployee"("id")
 ON DELETE RESTRICT ON UPDATE CASCADE,
 "phase" TEXT NOT NULL CHECK ("phase" IN ('ONBOARDING','OFFBOARDING')),
 "title" TEXT NOT NULL,
 "status" TEXT NOT NULL DEFAULT 'PENDING'
 CHECK ("status" IN ('PENDING','COMPLETED')),
 "dueDate" DATE,
 "completedAt" TIMESTAMP(3),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK (("status"='COMPLETED')=("completedAt" IS NOT NULL))
);

CREATE INDEX "HrLifecycleTask_employeeId_phase_status_idx"
ON "HrLifecycleTask"("employeeId","phase","status");

CREATE TABLE "HrDocumentReference" (
 "id" UUID PRIMARY KEY,
 "employeeId" UUID NOT NULL REFERENCES "HrEmployee"("id")
 ON DELETE RESTRICT ON UPDATE CASCADE,
 "documentType" TEXT NOT NULL,
 "encryptedReference" TEXT NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "HrDocumentReference_employeeId_documentType_idx"
ON "HrDocumentReference"("employeeId","documentType");

CREATE TABLE "HrLifecycleEvent" (
 "id" UUID PRIMARY KEY,
 "actorId" UUID NOT NULL REFERENCES "User"("id")
 ON DELETE RESTRICT ON UPDATE CASCADE,
 "entityType" TEXT NOT NULL,
 "entityId" UUID NOT NULL,
 "action" TEXT NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "HrLifecycleEvent_entityType_entityId_createdAt_idx"
ON "HrLifecycleEvent"("entityType","entityId","createdAt");

CREATE FUNCTION r13a_lifecycle_event_immutable()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'HR lifecycle events are immutable';
END;
$$;

CREATE TRIGGER r13a_lifecycle_event_immutable_trigger
BEFORE UPDATE OR DELETE ON "HrLifecycleEvent"
FOR EACH ROW EXECUTE FUNCTION r13a_lifecycle_event_immutable();

CREATE FUNCTION r13a_account_link_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
 IF OLD."userId" IS NOT NULL
 AND OLD."userId" IS DISTINCT FROM NEW."userId" THEN
  RAISE EXCEPTION 'Existing employee account links require a separate governed correction';
 END IF;
 RETURN NEW;
END;
$$;

CREATE TRIGGER r13a_account_link_guard_trigger
BEFORE UPDATE ON "HrEmployee"
FOR EACH ROW EXECUTE FUNCTION r13a_account_link_guard();

COMMIT;