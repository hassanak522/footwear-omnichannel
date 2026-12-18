import {runtimeSetting} from './runtime-configuration';
import {ConflictException} from '@nestjs/common';
import {Prisma} from '@prisma/client';

type Tx=Prisma.TransactionClient;

export function payrollAccountingCutover():Date{

 const raw=runtimeSetting('R12_ACCOUNTING_CUTOVER_AT')??'';

 if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(raw)){

  throw new ConflictException(
   'Approved R12 accounting cutover is not configured'
  );

 }

 const value=new Date(raw);

 if(
  !Number.isFinite(value.getTime())||
  value.toISOString()!==raw||
  value.getTime()>Date.now()
 ){

  throw new ConflictException(
   'Invalid R12 accounting cutover'
  );

 }

 return value;

}

export async function assertPayrollAccountingPeriod(
 tx:Tx,
 locationId:string,
 eventAt:Date
){

 if(
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(locationId)
 ){

  throw new ConflictException(
   'Invalid payroll accounting location'
  );

 }

 if(
  !(eventAt instanceof Date)||
  !Number.isFinite(eventAt.getTime())
 ){

  throw new ConflictException(
   'Invalid payroll accounting event date'
  );

 }

 const cutover=payrollAccountingCutover();

 const locations=await tx.$queryRaw<
  {id:string;active:boolean}[]
 >`
  SELECT "id","active"
  FROM "Location"
  WHERE "id"=${locationId}::uuid
  FOR SHARE
 `;

 if(
  locations.length!==1||
  !locations[0].active
 ){

  throw new ConflictException(
   'Active payroll accounting location required'
  );

 }

 const clock=await tx.$queryRaw<
  {postingAt:Date}[]
 >`
  SELECT
   clock_timestamp() AT TIME ZONE 'UTC'
   AS "postingAt"
 `;

 const postingAt=clock[0]?.postingAt;

 if(
  !(postingAt instanceof Date)||
  !Number.isFinite(postingAt.getTime())
 ){

  throw new ConflictException(
   'Database accounting clock unavailable'
  );

 }

 if(
  eventAt.getTime()<cutover.getTime()||
  eventAt.getTime()>postingAt.getTime()
 ){

  throw new ConflictException(
   'Payroll event outside approved accounting cutover'
  );

 }

 // Reuse the authoritative R12 database guard.
 // Its period lock remains held until transaction end.

 await tx.$executeRaw`
  SELECT r12_accounting_assert_period(
   ${locationId}::uuid,
   ${eventAt.toISOString()}::timestamptz
     AT TIME ZONE 'UTC',
   ${cutover.toISOString()}::timestamptz
     AT TIME ZONE 'UTC',
   ${postingAt.toISOString()}::timestamptz
     AT TIME ZONE 'UTC'
  )
 `;

 return {

  locationId,

  eventAt:eventAt.toISOString(),

  postingAt:postingAt.toISOString(),

  cutoverAt:cutover.toISOString(),

  accountingLocationActive:true,

  accountingPeriodChecked:true,

  historicalPostingAuthorized:false,

  postingAuthorized:false

 };

}

export async function assertPayrollPostingEnabled(){

 if(
  runtimeSetting('R12_ACCOUNTING_POSTING_ENABLED')!=='true'
 ){

  throw new ConflictException(
   'Authoritative R12 accounting posting is disabled'
  );

 }

}
