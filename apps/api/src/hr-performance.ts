// R13E_FINAL_AGGREGATE_SCOPE
import {
 Controller,Get,Post,Body,Query,
 UseGuards,Header,
 BadRequestException,
 ForbiddenException,
 ConflictException
} from '@nestjs/common';

import {
 CurrentUser,JwtAuthGuard,RolesGuard,
 Roles,Principal
} from './auth';

import {Db} from './db';

type Row=Record<string,any>;

function text(v:unknown,min=1,max=4000):string{
 if(typeof v!=='string'||
    v.trim().length<min||
    v.trim().length>max){
  throw new BadRequestException('Invalid text value');
 }
 return v.trim();
}

function id(v:unknown):string{
 const s=text(v,36,36);
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)){
  throw new BadRequestException('Invalid identifier');
 }
 return s;
}

function integer(v:unknown,min:number,max:number){
 if(typeof v!=='number'||
    !Number.isInteger(v)||v<min||v>max){
  throw new BadRequestException('Invalid numeric value');
 }
 return v;
}

function date(v:unknown){
 const s=text(v,10,10);
 const d=new Date(s+'T00:00:00.000Z');
 if(!/^\d{4}-\d{2}-\d{2}$/.test(s)||
    !Number.isFinite(d.getTime())||
    d.toISOString().slice(0,10)!==s){
  throw new BadRequestException('Invalid date');
 }
 return s;
}

function serialize(value:any){
 return JSON.parse(JSON.stringify(
  value,(_key,item)=>
   typeof item==='bigint'?item.toString():item
 ));
}

const managementRoles=[
 'SUPER_ADMIN','HR_MANAGER','HR_OFFICER',
 'BRANCH_MANAGER','WAREHOUSE_MANAGER'
];

@Controller('hr/performance')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles(...managementRoles,'EMPLOYEE')
export class HrPerformanceController{

 constructor(private db:Db){}

 private admin(a:Principal){
  return a.roles.includes('SUPER_ADMIN');
 }

 private employeeRole(a:Principal){
  return a.roles.includes('EMPLOYEE');
 }

 private management(a:Principal){
  if(this.employeeRole(a)||
     !a.roles.some(r=>managementRoles.includes(r))){
   throw new ForbiddenException(
    'Management authorization required'
   );
  }
 }

 private hrManager(a:Principal){
  this.management(a);
  if(!this.admin(a)&&!a.roles.includes('HR_MANAGER')){
   throw new ForbiddenException(
    'HR management authorization required'
   );
  }
 }

 private administrator(a:Principal){
  this.management(a);
  if(!this.admin(a)){
   throw new ForbiddenException(
    'Administrator authorization required'
   );
  }
 }

 private scope(a:Principal,locationId:string){
  if(!this.admin(a)&&!a.locations.includes(locationId)){
   throw new ForbiddenException('Workplace access denied');
  }
 }

 private async employee(
  tx:any,a:Principal,value:unknown,eligible=false
 ){
  const e=await tx.hrEmployee.findUnique({
   where:{id:id(value)},
   select:{
    id:true,userId:true,locationId:true,
    status:true,fullName:true,employeeNumber:true
   }
  });

  if(!e){
   throw new ForbiddenException('Employee unavailable');
  }

  this.scope(a,e.locationId);

  if(eligible&&!['ACTIVE','PROBATION'].includes(e.status)){
   throw new ConflictException('Employee is not eligible');
  }

  return e;
 }

 private async ownEmployee(tx:any,a:Principal){
  if(!this.employeeRole(a)||a.roles.length!==1){
   throw new ForbiddenException(
    'Dedicated employee account required'
   );
  }

  const e=await tx.hrEmployee.findUnique({
   where:{userId:a.id},
   select:{
    id:true,userId:true,status:true,locationId:true
   }
  });

  if(!e||!['ACTIVE','PROBATION'].includes(e.status)){
   throw new ForbiddenException(
    'Employee access unavailable'
   );
  }

  return e;
 }

 private prohibitSelf(a:Principal,e:Row){
  if(e.userId===a.id){
   throw new ForbiddenException(
    'Self-administration of performance is prohibited'
   );
  }
 }

 private async execute<T>(
  fn:(tx:any)=>Promise<T>
 ):Promise<T>{
  try{
   return await this.db.$transaction(fn,{
    isolationLevel:'Serializable'
   });
  }catch(error:any){
   if([
    'P2002','P2003','P2004','P2010','P2034'
   ].includes(error?.code)){
    throw new ConflictException(
     'Performance operation conflicts with existing records or integrity requirements'
    );
   }
   throw error;
  }
 }

 private async audit(
  tx:any,a:Principal,action:string,entityId:string
 ){
  await tx.auditLog.create({
   data:{
    actorId:a.id,
    action,
    entityType:'HrPerformance',
    entityId,
    after:{recorded:true}
   }
  });
 }

 private async recorded(
  tx:any,a:Principal,action:string,rows:Row[]
 ){
  if(!rows.length){
   throw new ConflictException('Record was not created');
  }

  await this.audit(tx,a,action,rows[0].id);

  return serialize(rows[0]);
 }

 @Get('workspace')
 @Header('Cache-Control','private, no-store')
 async workspace(
  @CurrentUser() a:Principal,
  @Query('cycleId') rawCycle?:string
 ){
  return this.db.$transaction(async tx=>{

   const self=this.employeeRole(a);

   const own=self
    ?await this.ownEmployee(tx,a)
    :null;

   if(!self)this.management(a);

   const scope=self
    ?{id:own.id}
    :this.admin(a)
     ?{}
     :{locationId:{in:a.locations}};

   const employees=await tx.hrEmployee.findMany({
    where:scope,
    select:{
     id:true,employeeNumber:true,
     fullName:true,locationId:true,status:true
    },
    orderBy:{employeeNumber:'asc'}
   });

   const employeeIds=employees.map(e=>e.id);
   const cycleId=rawCycle?id(rawCycle):null;

   // R13E_HISTORICAL_SCOPE
   const unrestrictedHistory=self||this.admin(a);
   const historicalLocations=a.locations;

   const cycles=await tx.$queryRaw<Row[]>`
    SELECT c.*,
     CASE WHEN x.id IS NULL
      THEN 'OPEN' ELSE 'CLOSED'
     END AS status
    FROM "HrPerformanceCycle" c
    LEFT JOIN "HrPerformanceCycleClosure" x
     ON x."cycleId"=c.id
    WHERE NOT ${self}
     OR EXISTS(
      SELECT 1 FROM "HrPerformanceObjective" o
      WHERE o."cycleId"=c.id
       AND o."employeeId"=ANY(${employeeIds}::uuid[])
     )
    ORDER BY c."startsOn" DESC
   `;

   const objectives=await tx.$queryRaw<Row[]>`
    SELECT o.id,o."cycleId",o."employeeId",
     o."locationId",o.title,o.description,
     o."targetMeasure",o."weightBasisPoints",
     CASE
      WHEN NOT ${self} OR p.id IS NOT NULL
      THEN COALESCE(ea."effectiveRating",o.rating)
      ELSE NULL
     END AS rating,
     CASE
      WHEN NOT ${self} OR p.id IS NOT NULL
      THEN ea."originalRating"
      ELSE NULL
     END AS "originalRating",
     CASE
      WHEN NOT ${self} OR p.id IS NOT NULL
      THEN o."assessmentStatus"
      ELSE 'ASSIGNED'
     END AS "assessmentStatus"
    FROM "HrPerformanceObjectiveRegister" o
    LEFT JOIN "HrPerformanceEffectiveAssessment" ea
     ON ea."objectiveId"=o.id
    LEFT JOIN "HrPerformanceAppraisal" p
     ON p."cycleId"=o."cycleId"
     AND p."employeeId"=o."employeeId"
    WHERE o."employeeId"=ANY(${employeeIds}::uuid[])
     AND (
      ${unrestrictedHistory}
      OR o."locationId"=ANY(${historicalLocations}::uuid[])
     )
     AND (
      ${cycleId}::uuid IS NULL
      OR o."cycleId"=${cycleId}::uuid
     )
    ORDER BY o."createdAt" DESC
   `;

   const appraisals=await tx.$queryRaw<Row[]>`
    SELECT p.*,
     e."effectiveScoreBasisPoints",
     e."approvedCorrections",
     e."pendingAcknowledgements"
      AS "pendingCorrectionAcknowledgements",
     k.feedback AS "employeeFeedback"
    FROM "HrPerformanceAppraisalRegister" p
    JOIN "HrPerformanceEffectiveAppraisal" e
     ON e."appraisalId"=p.id
    LEFT JOIN "HrPerformanceAcknowledgement" k
     ON k."appraisalId"=p.id
    WHERE p."employeeId"=ANY(${employeeIds}::uuid[])
     AND (
      ${unrestrictedHistory}
      OR (
       p."locationId"=ANY(${historicalLocations}::uuid[])
       AND NOT EXISTS (
        SELECT 1
        FROM "HrPerformanceObjective" historical_objective
        WHERE historical_objective."employeeId"=p."employeeId"
         AND historical_objective."cycleId"=p."cycleId"
         AND NOT (
          historical_objective."locationId"=
           ANY(${historicalLocations}::uuid[])
         )
       )
      )
     )
     AND (
      ${cycleId}::uuid IS NULL
      OR p."cycleId"=${cycleId}::uuid
     )
    ORDER BY p."createdAt" DESC
   `;

   const actions=await tx.$queryRaw<Row[]>`
    SELECT d.*,c.evidence AS "completionEvidence"
    FROM "HrPerformanceDevelopmentRegister" d
    JOIN "HrPerformanceAppraisal" p
     ON p.id=d."appraisalId"
    LEFT JOIN "HrPerformanceDevelopmentCompletion" c
     ON c."actionId"=d.id
    WHERE d."employeeId"=ANY(${employeeIds}::uuid[])
     AND (
      ${unrestrictedHistory}
      OR d."locationId"=ANY(${historicalLocations}::uuid[])
     )
     AND (
      ${cycleId}::uuid IS NULL
      OR p."cycleId"=${cycleId}::uuid
     )
    ORDER BY d."dueOn" ASC
   `;

   const corrections=await tx.$queryRaw<Row[]>`
    SELECT c.*,o.title AS "objectiveTitle"
    FROM "HrPerformanceCorrectionRegister" c
    JOIN "HrPerformanceObjective" o
     ON o.id=c."objectiveId"
    WHERE c."employeeId"=ANY(${employeeIds}::uuid[])
     AND (
      ${unrestrictedHistory}
      OR (
       c."locationId"=ANY(${historicalLocations}::uuid[])
       AND o."locationId"=ANY(${historicalLocations}::uuid[])
      )
     )
     AND (
      ${cycleId}::uuid IS NULL
      OR c."cycleId"=${cycleId}::uuid
     )
    ORDER BY c."createdAt" DESC,c.id DESC
   `;

   const notifications=[
    ...corrections
     .filter(c=>
      c.status==='AWAITING_ACKNOWLEDGEMENT'||
      (!self&&c.status==='PENDING')
     )
     .map(c=>({
      id:c.id,
      type:c.status==='PENDING'
       ?'CORRECTION_PENDING'
       :'CORRECTION_ACKNOWLEDGEMENT',
      message:c.status==='PENDING'
       ?'Performance correction requires a decision'
       :'Revised appraisal requires acknowledgement',
      employeeId:c.employeeId
     })),
    ...appraisals
     .filter(p=>!p.acknowledgementId)
     .map(p=>({
      id:p.id,
      type:'APPRAISAL_ACKNOWLEDGEMENT',
      message:'Appraisal awaiting employee acknowledgement',
      employeeId:p.employeeId
     })),
    ...actions
     .filter(d=>d.status==='OVERDUE')
     .map(d=>({
      id:d.id,
      type:'DEVELOPMENT_OVERDUE',
      message:d.title+' is overdue',
      employeeId:d.employeeId
     })),
    ...(!self?objectives
     .filter(o=>o.assessmentStatus==='PENDING')
     .map(o=>({
      id:o.id,
      type:'ASSESSMENT_PENDING',
      message:o.title+' requires assessment',
      employeeId:o.employeeId
     })):[])
   ];

   return serialize({
    employees,cycles,objectives,
    appraisals,actions,corrections,notifications,
    actorId:a.id,
    canRequestCorrection:self||(
     this.admin(a)||a.roles.includes('HR_MANAGER')
    ),
    canDecideCorrection:!self&&this.admin(a),
    employeeWorkspace:self,
    canManage:!self,
    canFinalize:!self&&(
     this.admin(a)||a.roles.includes('HR_MANAGER')
    ),
    canConfigure:!self&&this.admin(a)
   });

  },{isolationLevel:'RepeatableRead'});
 }

 @Post('cycles')
 @Roles('SUPER_ADMIN')
 @Header('Cache-Control','private, no-store')
 async createCycle(
  @CurrentUser() a:Principal,@Body() b:Row
 ){
  this.administrator(a);

  const code=text(b.code,2,50).toUpperCase();
  const title=text(b.title,3,200);
  const start=date(b.startsOn);
  const end=date(b.endsOn);

  if(end<start){
   throw new BadRequestException('Invalid performance period');
  }

  return this.execute(async tx=>{

   const rows=await tx.$queryRaw`
    INSERT INTO "HrPerformanceCycle"
     (code,title,"startsOn","endsOn","createdById")
    VALUES(
     ${code},${title},${start}::date,
     ${end}::date,${a.id}::uuid
    )
    RETURNING *
   `;

   return this.recorded(
    tx,a,'HR_PERFORMANCE_CYCLE_CREATED',rows
   );
  });
 }

 @Post('objectives')
 @Roles(...managementRoles)
 @Header('Cache-Control','private, no-store')
 async objective(
  @CurrentUser() a:Principal,@Body() b:Row
 ){
  this.management(a);

  const cycleId=id(b.cycleId);
  const title=text(b.title,3,200);
  const description=text(b.description,5,4000);
  const target=text(b.targetMeasure,1,1000);
  const weight=integer(b.weightBasisPoints,1,10000);

  return this.execute(async tx=>{

   const e=await this.employee(
    tx,a,b.employeeId,true
   );

   this.prohibitSelf(a,e);

   const rows=await tx.$queryRaw`
    INSERT INTO "HrPerformanceObjective"
     ("cycleId","employeeId","locationId",
      title,description,"targetMeasure",
      "weightBasisPoints","createdById")
    VALUES(
     ${cycleId}::uuid,${e.id}::uuid,
     ${e.locationId}::uuid,
     ${title},${description},${target},
     ${weight},${a.id}::uuid
    )
    RETURNING *
   `;

   return this.recorded(
    tx,a,'HR_PERFORMANCE_OBJECTIVE_CREATED',rows
   );
  });
 }

 @Post('assessments')
 @Roles(...managementRoles)
 @Header('Cache-Control','private, no-store')
 async assessment(
  @CurrentUser() a:Principal,@Body() b:Row
 ){
  this.management(a);

  const objectiveId=id(b.objectiveId);
  const rating=integer(b.rating,1,5);
  const evidence=text(b.evidence,5,4000);
  const remarks=text(b.remarks,5,4000);

  return this.execute(async tx=>{

   const objectives=await tx.$queryRaw`
    SELECT * FROM "HrPerformanceObjective"
    WHERE id=${objectiveId}::uuid
   `;

   const o=objectives[0];

   if(!o){
    throw new ForbiddenException('Objective unavailable');
   }

   this.scope(a,o.locationId);

   const e=await this.employee(
    tx,a,o.employeeId
   );

   this.prohibitSelf(a,e);

   const rows=await tx.$queryRaw`
    INSERT INTO "HrPerformanceAssessment"
     ("objectiveId",rating,evidence,
      remarks,"assessedById")
    VALUES(
     ${objectiveId}::uuid,${rating},
     ${evidence},${remarks},${a.id}::uuid
    )
    RETURNING *
   `;

   return this.recorded(
    tx,a,'HR_PERFORMANCE_ASSESSMENT_CREATED',rows
   );
  });
 }

 @Post('appraisals')
 @Roles('SUPER_ADMIN','HR_MANAGER')
 @Header('Cache-Control','private, no-store')
 async appraisal(
  @CurrentUser() a:Principal,@Body() b:Row
 ){
  this.hrManager(a);

  const cycleId=id(b.cycleId);
  const strengths=text(b.strengths,5,4000);
  const improvements=text(b.improvementAreas,5,4000);
  const plan=text(b.developmentPlan,5,4000);

  return this.execute(async tx=>{

   const e=await this.employee(
    tx,a,b.employeeId
   );

   this.prohibitSelf(a,e);

   const historicalObjectives=await tx.$queryRaw`
    SELECT DISTINCT "locationId"
    FROM "HrPerformanceObjective"
    WHERE "cycleId"=${cycleId}::uuid
     AND "employeeId"=${e.id}::uuid
   `;

   for(const objective of historicalObjectives){
    this.scope(a,objective.locationId);
   }

   const summary=await tx.$queryRaw`
    SELECT
     COUNT(o.id)::int AS objectives,
     COUNT(s.id)::int AS assessments,
     COALESCE(SUM(o."weightBasisPoints"),0)::int
      AS weight,
     ROUND(
      COALESCE(
       SUM(o."weightBasisPoints"*s.rating),0
      )::numeric/5
     )::int AS score
    FROM "HrPerformanceObjective" o
    LEFT JOIN "HrPerformanceAssessment" s
     ON s."objectiveId"=o.id
    WHERE o."cycleId"=${cycleId}::uuid
     AND o."employeeId"=${e.id}::uuid
   `;

   const s=summary[0];

   if(!s.objectives||
      s.objectives!==s.assessments||
      s.weight!==10000){
    throw new ConflictException(
     'All objectives must be assessed and weights must total 100%'
    );
   }

   const rows=await tx.$queryRaw`
    INSERT INTO "HrPerformanceAppraisal"
     ("cycleId","employeeId","locationId",
      "weightedScoreBasisPoints",strengths,
      "improvementAreas","developmentPlan",
      "finalizedById")
    VALUES(
     ${cycleId}::uuid,${e.id}::uuid,
     ${e.locationId}::uuid,${s.score},
     ${strengths},${improvements},${plan},
     ${a.id}::uuid
    )
    RETURNING *
   `;

   return this.recorded(
    tx,a,'HR_PERFORMANCE_APPRAISAL_FINALIZED',rows
   );
  });
 }

 @Post('acknowledgements')
 @Roles('EMPLOYEE')
 @Header('Cache-Control','private, no-store')
 async acknowledge(
  @CurrentUser() a:Principal,@Body() b:Row
 ){
  const appraisalId=id(b.appraisalId);
  const feedback=text(b.feedback,1,4000);

  return this.execute(async tx=>{

   const e=await this.ownEmployee(tx,a);

   const appraisal=await tx.$queryRaw`
    SELECT id FROM "HrPerformanceAppraisal"
    WHERE id=${appraisalId}::uuid
     AND "employeeId"=${e.id}::uuid
   `;

   if(!appraisal.length){
    throw new ForbiddenException('Appraisal unavailable');
   }

   const rows=await tx.$queryRaw`
    INSERT INTO "HrPerformanceAcknowledgement"
     ("appraisalId","employeeUserId",feedback)
    VALUES(
     ${appraisalId}::uuid,${a.id}::uuid,${feedback}
    )
    RETURNING *
   `;

   return this.recorded(
    tx,a,'HR_PERFORMANCE_APPRAISAL_ACKNOWLEDGED',rows
   );
  });
 }

 @Post('development-actions')
 @Roles('SUPER_ADMIN','HR_MANAGER')
 @Header('Cache-Control','private, no-store')
 async development(
  @CurrentUser() a:Principal,@Body() b:Row
 ){
  this.hrManager(a);

  const appraisalId=id(b.appraisalId);
  const title=text(b.title,3,200);
  const measure=text(b.successMeasure,5,2000);
  const due=date(b.dueOn);

  return this.execute(async tx=>{

   const appraisals=await tx.$queryRaw`
    SELECT * FROM "HrPerformanceAppraisal"
    WHERE id=${appraisalId}::uuid
   `;

   const p=appraisals[0];

   if(!p){
    throw new ForbiddenException('Appraisal unavailable');
   }

   this.scope(a,p.locationId);

   const e=await this.employee(tx,a,p.employeeId);

   this.prohibitSelf(a,e);

   const rows=await tx.$queryRaw`
    INSERT INTO "HrPerformanceDevelopmentAction"
     ("appraisalId",title,"successMeasure",
      "dueOn","assignedById")
    VALUES(
     ${appraisalId}::uuid,${title},
     ${measure},${due}::date,${a.id}::uuid
    )
    RETURNING *
   `;

   return this.recorded(
    tx,a,'HR_PERFORMANCE_DEVELOPMENT_ASSIGNED',rows
   );
  });
 }

 @Post('development-completions')
 @Roles('SUPER_ADMIN','HR_MANAGER')
 @Header('Cache-Control','private, no-store')
 async completeDevelopment(
  @CurrentUser() a:Principal,@Body() b:Row
 ){
  this.hrManager(a);

  const actionId=id(b.actionId);
  const evidence=text(b.evidence,5,4000);

  return this.execute(async tx=>{

   const actions=await tx.$queryRaw`
    SELECT * FROM "HrPerformanceDevelopmentRegister"
    WHERE id=${actionId}::uuid
   `;

   const d=actions[0];

   if(!d){
    throw new ForbiddenException(
     'Development action unavailable'
    );
   }

   this.scope(a,d.locationId);

   const e=await this.employee(tx,a,d.employeeId);

   this.prohibitSelf(a,e);

   const rows=await tx.$queryRaw`
    INSERT INTO "HrPerformanceDevelopmentCompletion"
     ("actionId",evidence,"completedById")
    VALUES(
     ${actionId}::uuid,${evidence},${a.id}::uuid
    )
    RETURNING *
   `;

   return this.recorded(
    tx,a,'HR_PERFORMANCE_DEVELOPMENT_COMPLETED',rows
   );
  });
 }

 @Post('cycle-closures')
 @Roles('SUPER_ADMIN')
 @Header('Cache-Control','private, no-store')
 async closeCycle(
  @CurrentUser() a:Principal,@Body() b:Row
 ){
  this.administrator(a);

  const cycleId=id(b.cycleId);
  const reason=text(b.reason,5,2000);

  return this.execute(async tx=>{

   const rows=await tx.$queryRaw`
    INSERT INTO "HrPerformanceCycleClosure"
     ("cycleId","closedById",reason)
    VALUES(
     ${cycleId}::uuid,${a.id}::uuid,${reason}
    )
    RETURNING *
   `;

   return this.recorded(
    tx,a,'HR_PERFORMANCE_CYCLE_CLOSED',rows
   );
  });
 }

 // R13E_CORRECTION_INTEGRATION

 private async correctionAccess(
  tx:any,a:Principal,appraisalId:string
 ){
  const rows=await tx.$queryRaw`
   SELECT *
   FROM "HrPerformanceAppraisal"
   WHERE id=${appraisalId}::uuid
  `;

  const p=rows[0];

  if(!p){
   throw new ForbiddenException(
    'Appraisal unavailable'
   );
  }

  if(this.employeeRole(a)){

   const e=await this.ownEmployee(tx,a);

   if(e.id!==p.employeeId){
    throw new ForbiddenException(
     'Appraisal ownership required'
    );
   }

  }else{

   this.hrManager(a);
   this.scope(a,p.locationId);

   const e=await this.employee(
    tx,a,p.employeeId
   );

   this.prohibitSelf(a,e);

  }

  return p;
 }

 @Post('correction-requests')
 @Roles('SUPER_ADMIN','HR_MANAGER','EMPLOYEE')
 @Header('Cache-Control','private, no-store')
 async requestCorrection(
  @CurrentUser() a:Principal,
  @Body() b:Row
 ){

  const appraisalId=id(b.appraisalId);
  const objectiveId=id(b.objectiveId);
  const proposedRating=integer(b.proposedRating,1,5);
  const reason=text(b.reason,5,4000);
  const evidence=text(b.evidence,5,4000);

  return this.execute(async tx=>{

   const p=await this.correctionAccess(
    tx,a,appraisalId
   );

   const assessments=await tx.$queryRaw`
    SELECT *
    FROM "HrPerformanceEffectiveAssessment"
    WHERE "objectiveId"=${objectiveId}::uuid
     AND "employeeId"=${p.employeeId}::uuid
     AND "cycleId"=${p.cycleId}::uuid
   `;

   const assessment=assessments[0];

   if(!assessment){
    throw new ForbiddenException(
     'Objective unavailable for correction'
    );
   }

   if(!this.employeeRole(a)){
    this.scope(a,assessment.locationId);
   }

   if(assessment.effectiveRating===proposedRating){
    throw new BadRequestException(
     'Proposed rating must differ from current rating'
    );
   }

   const rows=await tx.$queryRaw`
    INSERT INTO "HrPerformanceCorrectionRequest"
     (
      "appraisalId","objectiveId",
      "previousRating","proposedRating",
      reason,evidence,"requestedById"
     )
    VALUES(
     ${appraisalId}::uuid,
     ${objectiveId}::uuid,
     ${assessment.effectiveRating},
     ${proposedRating},
     ${reason},${evidence},${a.id}::uuid
    )
    RETURNING *
   `;

   return this.recorded(
    tx,a,'HR_PERFORMANCE_CORRECTION_REQUESTED',rows
   );

  });

 }

 @Post('correction-decisions')
 @Roles('SUPER_ADMIN')
 @Header('Cache-Control','private, no-store')
 async decideCorrection(
  @CurrentUser() a:Principal,
  @Body() b:Row
 ){

  this.administrator(a);

  const requestId=id(b.requestId);
  const decision=text(b.decision,8,8);
  const reason=text(b.reason,5,4000);

  if(!['APPROVED','REJECTED'].includes(decision)){
   throw new BadRequestException(
    'Invalid correction decision'
   );
  }

  return this.execute(async tx=>{

   const requests=await tx.$queryRaw`
    SELECT *
    FROM "HrPerformanceCorrectionRegister"
    WHERE id=${requestId}::uuid
   `;

   const r=requests[0];

   if(!r){
    throw new ForbiddenException(
     'Correction request unavailable'
    );
   }

   await this.correctionAccess(
    tx,a,r.appraisalId
   );

   if(r.requestedById===a.id){
    throw new ForbiddenException(
     'Independent administrator required'
    );
   }

   if(r.status!=='PENDING'){
    throw new ConflictException(
     'Correction has already been decided'
    );
   }

   const rows=await tx.$queryRaw`
    INSERT INTO "HrPerformanceCorrectionDecision"
     ("requestId",decision,reason,"decidedById")
    VALUES(
     ${requestId}::uuid,
     ${decision},${reason},${a.id}::uuid
    )
    RETURNING *
   `;

   return this.recorded(
    tx,a,'HR_PERFORMANCE_CORRECTION_'+decision,rows
   );

  });

 }

 @Post('correction-acknowledgements')
 @Roles('EMPLOYEE')
 @Header('Cache-Control','private, no-store')
 async acknowledgeCorrection(
  @CurrentUser() a:Principal,
  @Body() b:Row
 ){

  const decisionId=id(b.decisionId);
  const feedback=text(b.feedback,1,4000);

  return this.execute(async tx=>{

   const e=await this.ownEmployee(tx,a);

   const corrections=await tx.$queryRaw`
    SELECT *
    FROM "HrPerformanceCorrectionRegister"
    WHERE "decisionId"=${decisionId}::uuid
     AND "employeeId"=${e.id}::uuid
     AND status='AWAITING_ACKNOWLEDGEMENT'
   `;

   if(!corrections.length){
    throw new ForbiddenException(
     'Correction acknowledgement unavailable'
    );
   }

   const rows=await tx.$queryRaw`
    INSERT INTO "HrPerformanceCorrectionAcknowledgement"
     ("decisionId","employeeUserId",feedback)
    VALUES(
     ${decisionId}::uuid,
     ${a.id}::uuid,${feedback}
    )
    RETURNING *
   `;

   return this.recorded(
    tx,a,'HR_PERFORMANCE_CORRECTION_ACKNOWLEDGED',rows
   );

  });

 }

 @Get('analytics')
 @Roles(...managementRoles)
 @Header('Cache-Control','private, no-store')
 async analytics(@CurrentUser() a:Principal){

  this.management(a);

  const scope=this.admin(a)
   ?{}
   :{locationId:{in:a.locations}};

  return this.db.$transaction(async tx=>{

   const employees=await tx.hrEmployee.findMany({
    where:scope,
    select:{
     id:true,locationId:true,
     departmentId:true,status:true,userId:true
    }
   });

   const ids=employees.map(e=>e.id);
   const unrestrictedHistory=this.admin(a);
   const historicalLocations=a.locations;

   const byStatus:Record<string,number>={};
   const byLocation:Record<string,number>={};
   const byDepartment:Record<string,number>={};

   for(const e of employees){

    byStatus[e.status]=(byStatus[e.status]||0)+1;

    byLocation[e.locationId]=
     (byLocation[e.locationId]||0)+1;

    const department=e.departmentId||'UNASSIGNED';

    byDepartment[department]=
     (byDepartment[department]||0)+1;
   }

   const pendingLeave=await tx.hrLeaveApplication.count({
    where:{
     employeeId:{in:ids},
     r13b_LeaveDecision_applicationId:{is:null}
    }
   });

   const performance=await tx.$queryRaw<Row[]>`
    SELECT
     COUNT(*)::int AS objectives,
     COUNT(*) FILTER(
      WHERE "assessmentStatus"='PENDING'
     )::int AS "pendingAssessments"
    FROM "HrPerformanceObjectiveRegister"
    WHERE "employeeId"=ANY(${ids}::uuid[])
     AND (
      ${unrestrictedHistory}
      OR "locationId"=ANY(${historicalLocations}::uuid[])
     )
   `;

   const appraisals=await tx.$queryRaw<Row[]>`
    SELECT
     COUNT(*)::int AS finalized,
     COUNT(*) FILTER(
      WHERE "acknowledgementId" IS NULL
     )::int AS "pendingAcknowledgements",
     ROUND(AVG(e."effectiveScoreBasisPoints"))::int
      AS "averageScoreBasisPoints",
     ROUND(AVG(p."weightedScoreBasisPoints"))::int
      AS "averageOriginalScoreBasisPoints",
     COALESCE(SUM(e."approvedCorrections"),0)::int
      AS "approvedCorrections",
     COALESCE(SUM(e."pendingAcknowledgements"),0)::int
      AS "pendingCorrectionAcknowledgements"
    FROM "HrPerformanceAppraisalRegister" p
    JOIN "HrPerformanceEffectiveAppraisal" e
     ON e."appraisalId"=p.id
    WHERE p."employeeId"=ANY(${ids}::uuid[])
     AND (
      ${unrestrictedHistory}
      OR (
       p."locationId"=ANY(${historicalLocations}::uuid[])
       AND NOT EXISTS (
        SELECT 1
        FROM "HrPerformanceObjective" historical_objective
        WHERE historical_objective."employeeId"=p."employeeId"
         AND historical_objective."cycleId"=p."cycleId"
         AND NOT (
          historical_objective."locationId"=
           ANY(${historicalLocations}::uuid[])
         )
       )
      )
     )
   `;

   const development=await tx.$queryRaw<Row[]>`
    SELECT
     COUNT(*)::int AS assigned,
     COUNT(*) FILTER(
      WHERE status='COMPLETED'
     )::int AS completed,
     COUNT(*) FILTER(
      WHERE status='OVERDUE'
     )::int AS overdue
    FROM "HrPerformanceDevelopmentRegister"
    WHERE "employeeId"=ANY(${ids}::uuid[])
     AND (
      ${unrestrictedHistory}
      OR "locationId"=ANY(${historicalLocations}::uuid[])
     )
   `;

   return serialize({
    totalEmployees:employees.length,
    activeEmployees:employees.filter(e=>
     ['ACTIVE','PROBATION'].includes(e.status)
    ).length,
    linkedAccounts:employees.filter(e=>e.userId).length,
    pendingLeave,
    byStatus,byLocation,byDepartment,
    performance:performance[0],
    appraisals:appraisals[0],
    development:development[0],
    generatedAt:new Date(),
    performancePeriod:'ALL_RECORDED_CYCLES'
   });

  },{isolationLevel:'RepeatableRead'});
 }

}