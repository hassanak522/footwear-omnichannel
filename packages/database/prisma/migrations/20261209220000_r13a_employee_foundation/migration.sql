BEGIN;

CREATE TABLE "HrDepartment" (
    "id" UUID NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL UNIQUE,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT TRUE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE "HrDesignation" (
    "id" UUID NOT NULL PRIMARY KEY,
    "departmentId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT TRUE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HrDesignation_departmentId_fkey"
      FOREIGN KEY ("departmentId")
      REFERENCES "HrDepartment"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "HrDesignation_departmentId_name_key"
ON "HrDesignation"("departmentId","name");

CREATE TABLE "HrEmployee" (
    "id" UUID NOT NULL PRIMARY KEY,
    "employeeNumber" TEXT NOT NULL UNIQUE,
    "fullName" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "joiningDate" DATE NOT NULL,
    "employmentType" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PROBATION',
    "departmentId" UUID NOT NULL,
    "designationId" UUID NOT NULL,
    "locationId" UUID NOT NULL,
    "userId" UUID UNIQUE,
    "managerId" UUID,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrEmployee_departmentId_fkey"
      FOREIGN KEY ("departmentId")
      REFERENCES "HrDepartment"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE,

    CONSTRAINT "HrEmployee_designationId_fkey"
      FOREIGN KEY ("designationId")
      REFERENCES "HrDesignation"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE,

    CONSTRAINT "HrEmployee_locationId_fkey"
      FOREIGN KEY ("locationId")
      REFERENCES "Location"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE,

    CONSTRAINT "HrEmployee_userId_fkey"
      FOREIGN KEY ("userId")
      REFERENCES "User"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE,

    CONSTRAINT "HrEmployee_createdById_fkey"
      FOREIGN KEY ("createdById")
      REFERENCES "User"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE,

    CONSTRAINT "HrEmployee_managerId_fkey"
      FOREIGN KEY ("managerId")
      REFERENCES "HrEmployee"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE,

    CONSTRAINT "HrEmployee_type_check"
      CHECK ("employmentType" IN (
        'PERMANENT','CONTRACTUAL','TEMPORARY',
        'PART_TIME','INTERN'
      )),

    CONSTRAINT "HrEmployee_status_check"
      CHECK ("status" IN (
        'PROBATION','ACTIVE','SUSPENDED',
        'RESIGNED','TERMINATED'
      )),

    CONSTRAINT "HrEmployee_number_check"
      CHECK ("employeeNumber" ~ '^[A-Z0-9_-]{2,40}$'),

    CONSTRAINT "HrEmployee_name_check"
      CHECK (length(trim("fullName")) BETWEEN 2 AND 160),

    CONSTRAINT "HrEmployee_manager_check"
      CHECK ("managerId" IS NULL OR "managerId" <> "id")
);

CREATE INDEX "HrEmployee_locationId_status_idx"
ON "HrEmployee"("locationId","status");

CREATE INDEX "HrEmployee_departmentId_status_idx"
ON "HrEmployee"("departmentId","status");

CREATE INDEX "HrEmployee_managerId_idx"
ON "HrEmployee"("managerId");

CREATE TABLE "HrEmployeeEvent" (
    "id" UUID NOT NULL PRIMARY KEY,
    "employeeId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "eventType" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrEmployeeEvent_employeeId_fkey"
      FOREIGN KEY ("employeeId")
      REFERENCES "HrEmployee"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE,

    CONSTRAINT "HrEmployeeEvent_actorId_fkey"
      FOREIGN KEY ("actorId")
      REFERENCES "User"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE,

    CONSTRAINT "HrEmployeeEvent_reason_check"
      CHECK (length(trim("reason")) BETWEEN 5 AND 1000)
);

CREATE INDEX "HrEmployeeEvent_employeeId_createdAt_idx"
ON "HrEmployeeEvent"("employeeId","createdAt");

CREATE FUNCTION r13a_employee_event_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'Employee history is immutable';
END;
$$;

CREATE TRIGGER r13a_employee_event_immutable_trigger
BEFORE UPDATE OR DELETE ON "HrEmployeeEvent"
FOR EACH ROW
EXECUTE FUNCTION r13a_employee_event_immutable();

CREATE FUNCTION r13a_employee_assignment_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    IF NOT EXISTS (
        SELECT 1
        FROM "HrDesignation" d
        JOIN "HrDepartment" p
          ON p."id" = d."departmentId"
        WHERE d."id" = NEW."designationId"
          AND d."departmentId" = NEW."departmentId"
          AND d."active" = TRUE
          AND p."active" = TRUE
    ) THEN
        RAISE EXCEPTION 'Invalid department and designation';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM "Location"
        WHERE "id" = NEW."locationId"
          AND "active" = TRUE
    ) THEN
        RAISE EXCEPTION 'Inactive or invalid employee location';
    END IF;

    IF NEW."managerId" IS NOT NULL THEN

        IF EXISTS (
            WITH RECURSIVE hierarchy AS (
                SELECT "id","managerId"
                FROM "HrEmployee"
                WHERE "id" = NEW."managerId"

                UNION

                SELECT e."id",e."managerId"
                FROM "HrEmployee" e
                JOIN hierarchy h
                  ON e."id" = h."managerId"
            )
            SELECT 1 FROM hierarchy
            WHERE "id" = NEW."id"
        ) THEN
            RAISE EXCEPTION 'Circular reporting hierarchy';
        END IF;

    END IF;

    IF TG_OP = 'UPDATE' THEN

        IF OLD."employeeNumber" <> NEW."employeeNumber" THEN
            RAISE EXCEPTION 'Employee number is immutable';
        END IF;

        IF OLD."status" IN ('RESIGNED','TERMINATED')
           AND OLD."status" <> NEW."status" THEN
            RAISE EXCEPTION 'Closed employment requires separate rehire workflow';
        END IF;

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r13a_employee_assignment_guard_trigger
BEFORE INSERT OR UPDATE ON "HrEmployee"
FOR EACH ROW
EXECUTE FUNCTION r13a_employee_assignment_guard();

COMMIT;