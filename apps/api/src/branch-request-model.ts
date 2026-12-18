import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { Prisma } from '@prisma/client';
import { Principal, assertLocation } from './auth';

export const DRAFT='R22_BRANCH_REQUEST_DRAFT';
export const DECISION='R22_BRANCH_REQUEST_DECISION';
export const draftKey=(id:string)=>'r22b:draft:'+id;
export const decisionKey=(id:string)=>'r22b:decision:'+id;
export const transferKey=(id:string)=>'r22b:transfer:'+id;
export const json=(v:unknown):Prisma.InputJsonValue=>JSON.parse(JSON.stringify(v));
export type Tx=Prisma.TransactionClient;
class BranchLine{
 @IsUUID() variantId!:string;
 @IsInt() @Min(1) @Max(1000000) quantity!:number;
}
export class BranchRequestDto{
 @IsUUID() requestId!:string;
 @IsUUID() sourceId!:string;
 @IsUUID() destinationId!:string;
 @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ValidateNested({each:true}) @Type(()=>BranchLine) items!:BranchLine[];
 @IsOptional() @IsIn(['NON_TRADE']) stockChannel?:'NON_TRADE';
 @IsOptional() @IsObject() cartonPlan?:Record<string,unknown>;
 @IsOptional() @IsString() @MaxLength(500) note?:string;
 @IsOptional() @IsUUID() deviceId?:string;
 @IsOptional() @IsUUID() shiftId?:string;
}
export class BranchReviewDto{
 @IsUUID() requestId!:string;
 @IsIn(['APPROVED','REJECTED']) decision!:'APPROVED'|'REJECTED';
 @IsString() @MinLength(5) @MaxLength(500) reason!:string;
}
export type BranchTransfer={
 sourceId:string;destinationId:string;items:{variantId:string;quantity:number}[];
 idempotencyKey:string;stockChannel?:'NON_TRADE';cartonPlan?:Record<string,unknown>;
};
export type DraftPayload={
 requestId:string;requestedById:string;requestedBy:string;deviceId:string|null;shiftId:string|null;
 note:string;destinationId:string;transfer:BranchTransfer;
};
export type Origin={mode:'DIRECT'|'REVIEW';requestId:string;note:string};
export function manager(u:Principal){return u.roles.includes('SUPER_ADMIN')||u.roles.includes('BRANCH_MANAGER');}
export function validId(id:string){if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id||''))throw new BadRequestException('Valid branch or request identifier required');}
export async function branch(tx:Tx,id:string,u:Principal){
 validId(id);assertLocation(u,id);
 const l=await tx.location.findUnique({where:{id},select:{id:true,name:true,type:true,active:true}});
 if(!l?.active||l.type!=='BRANCH')throw new ForbiddenException('Active assigned branch required');
 return l;
}
export async function lockRequest(tx:Tx,id:string){
 await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${draftKey(id)}))`;
}
export async function readDraft(tx:Tx,id:string){
 const row=await tx.integrationEvent.findUnique({where:{idempotencyKey:draftKey(id)}});
 if(!row||row.source!==DRAFT)throw new BadRequestException('Stock request draft not found');
 return row.payload as unknown as DraftPayload;
}
export async function readDecision(tx:Tx,id:string){
 const row=await tx.integrationEvent.findUnique({where:{idempotencyKey:decisionKey(id)}});
 if(row&&row.source!==DECISION)throw new ConflictException('Request decision evidence conflict');
 return row?row.payload as unknown as {requestId:string;decision:'APPROVED'|'REJECTED';transferId:string|null;reviewedById:string;reason:string}:null;
}
export async function saveDecision(tx:Tx,d:DraftPayload,u:Principal,decision:'APPROVED'|'REJECTED',reason:string,transferId:string|null){
 const payload={requestId:d.requestId,decision,transferId,reviewedById:u.id,reason};
 await tx.integrationEvent.create({data:{source:DECISION,eventType:d.requestId,idempotencyKey:decisionKey(d.requestId),payload:json(payload),processedAt:new Date()}});
 await tx.auditLog.create({data:{actorId:u.id,action:'BRANCH_STOCK_REQUEST_'+decision,entityType:'BranchStockRequest',entityId:d.requestId,before:json({status:'PENDING_REVIEW'}),after:json(payload)}});
 return payload;
}
export function transferPayload(d:BranchRequestDto):BranchTransfer{
 return {sourceId:d.sourceId,destinationId:d.destinationId,items:d.items.map(i=>({variantId:i.variantId,quantity:i.quantity})),
  idempotencyKey:transferKey(d.requestId),...(d.stockChannel?{stockChannel:d.stockChannel}:{}),...(d.cartonPlan?{cartonPlan:d.cartonPlan}:{})};
}
export async function cashierTerminal(tx:Tx,d:BranchRequestDto,u:Principal){
 if(!d.deviceId||!d.shiftId)throw new ForbiddenException('A registered terminal and active cashier shift are required');
 const shift=await tx.posShift.findUnique({where:{id:d.shiftId},include:{device:true}});
 if(!shift||shift.status!=='OPEN'||shift.cashierId!==u.id||shift.deviceId!==d.deviceId||
   shift.locationId!==d.destinationId||!shift.device.active||shift.device.locationId!==d.destinationId)
  throw new ForbiddenException('Cashier shift and terminal must belong to this branch');
}
