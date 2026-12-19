BEGIN;

-- Scope owner policy decisions only. No salary, payment, correction or accounting journal is created.
CREATE TABLE "R22PayrollOwnerRelease"(
 "requestId" uuid PRIMARY KEY REFERENCES "HrPayrollActivationRequest"(id) ON DELETE RESTRICT,
 "ownerId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
 "operation" text NOT NULL,
 "decision" text NOT NULL CHECK ("decision" IN ('APPROVED','REJECTED')),
 "runtimeVersion" integer NOT NULL CHECK ("runtimeVersion">0),
 "evidenceReference" text NOT NULL CHECK (length(btrim("evidenceReference")) BETWEEN 5 AND 500),
 "assessment" text NOT NULL CHECK (length(btrim("assessment")) BETWEEN 20 AND 2000),
 "reason" text NOT NULL CHECK (length(btrim("reason")) BETWEEN 10 AND 500),
 "createdAt" timestamp(3) NOT NULL DEFAULT (clock_timestamp() AT TIME ZONE 'UTC')
);

CREATE FUNCTION r22f_payroll_owner_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r "HrPayrollActivationRequest"%ROWTYPE; p RECORD;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Owner payroll release evidence is immutable'; END IF;
 IF NOT r22e_sole_owner(NEW."ownerId") THEN RAISE EXCEPTION 'Sole active owner required'; END IF;
 SELECT * INTO STRICT r FROM "HrPayrollActivationRequest" WHERE id=NEW."requestId" FOR UPDATE;
 SELECT version,value INTO STRICT p FROM "EnterprisePolicy" WHERE code='R22_RUNTIME_CONFIGURATION' FOR SHARE;
 IF p.version<>NEW."runtimeVersion" OR r."requestedById"<>NEW."ownerId"
  OR r.operation<>NEW.operation OR r."evidenceReference"<>NEW."evidenceReference"
  OR EXISTS(SELECT 1 FROM "HrPayrollActivationDecision" WHERE "requestId"=r.id) THEN
  RAISE EXCEPTION 'Current undecided owner payroll request required';
 END IF;
 IF NEW.decision='APPROVED' THEN
  IF r.action<>'ENABLE' OR r22e_accounting_cutover() IS NULL OR p.value->'pending' IS DISTINCT FROM 'null'::jsonb THEN
   RAISE EXCEPTION 'Approved accounting configuration and ENABLE request required';
  END IF;
  PERFORM r13dc4_assert_release_dependencies(r.operation);
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER r22f_payroll_owner_immutable BEFORE INSERT OR UPDATE OR DELETE ON "R22PayrollOwnerRelease"
FOR EACH ROW EXECUTE FUNCTION r22f_payroll_owner_guard();

CREATE FUNCTION r22f_payroll_owner_evidence(p_request uuid,p_actor uuid,p_decision text,p_reference text,p_detail text)
RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT r22e_sole_owner(p_actor) AND EXISTS(
  SELECT 1 FROM "R22PayrollOwnerRelease" d
  JOIN "EnterprisePolicy" p ON p.code='R22_RUNTIME_CONFIGURATION' AND p.version=d."runtimeVersion"
  WHERE d."requestId"=p_request AND d."ownerId"=p_actor AND d.decision=p_decision
    AND (CASE WHEN p_reference IS NULL THEN d.reason=p_detail
              ELSE d."evidenceReference"=p_reference AND d.assessment=p_detail END)
 )
$$;

-- Preserve all chronology, dependency, certification, emergency suspension and transaction guards.
DO $patch$
DECLARE f text; old text; matches integer;
BEGIN
 f:=pg_get_functiondef(to_regprocedure('r13dc4_validate_release_certification()'));
 SELECT count(*),min(m[1]) INTO matches,old FROM regexp_matches(f,
 $rx$(OR[[:space:]]+request_record[.]"requestedById"[[:space:]]*=[[:space:]]*NEW[.]"reviewedById")$rx$,'g') AS q(m);
 IF matches<>1 THEN RAISE EXCEPTION 'Unexpected payroll certification guard: %',matches; END IF;
 f:=replace(f,old,$new$OR (request_record."requestedById"=NEW."reviewedById" AND NOT
  r22f_payroll_owner_evidence(NEW."requestId",NEW."reviewedById",'APPROVED',NEW."evidenceReference",NEW.assessment))$new$);
 EXECUTE f;
 f:=pg_get_functiondef(to_regprocedure('r13d8a_validate_activation_decision()'));
 SELECT count(*),min(m[1]) INTO matches,old FROM regexp_matches(f,
 $rx$(IF[[:space:]]+request[.]"requestedById"[[:space:]]*=[[:space:]]*NEW[.]"decidedById"[[:space:]]+THEN)$rx$,'g') AS q(m);
 IF matches<>1 THEN RAISE EXCEPTION 'Unexpected payroll decision guard: %',matches; END IF;
 EXECUTE replace(f,old,$new$IF request."requestedById"=NEW."decidedById" AND NOT
  r22f_payroll_owner_evidence(NEW."requestId",NEW."decidedById",NEW.decision,NULL,NEW.reason) THEN$new$);
END;
$patch$;
COMMIT;
