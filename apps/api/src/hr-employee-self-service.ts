import {
 Controller,
 Get,
 Post,
 Body,
 Query,
 Param,
 Header,
 UseGuards,
 ForbiddenException,
 BadRequestException,
 ConflictException
} from '@nestjs/common';

import {
 CurrentUser,
 JwtAuthGuard,
 RolesGuard,
 Roles,
 Principal
} from './auth';

import { Db } from './db';
import { decrypt } from './hr-administration';

import {
 HrWorkforceResolutionController
} from './hr-workforce-resolution';

type Row = Record<string,any>;

function serialize(value:any):any {
 return JSON.parse(
  JSON.stringify(
   value,
   (_key,item)=>
    typeof item==='bigint'
     ?item.toString()
     :item
  )
 );
}

function year(value?:string):number {
 const current=new Date(
  Date.now()+5*3600000
 ).getUTCFullYear();

 if(value===undefined||value==='')return current;

 if(!/^\d{4}$/.test(value))
  throw new BadRequestException('Invalid year');

 const result=Number(value);

 if(result<2000||result>2100)
  throw new BadRequestException('Invalid year');

 return result;
}

function month(value?:string):number {
 const current=new Date(
  Date.now()+5*3600000
 ).getUTCMonth()+1;

 if(value===undefined||value==='')return current;

 if(!/^\d{1,2}$/.test(value))
  throw new BadRequestException('Invalid month');

 const result=Number(value);

 if(result<1||result>12)
  throw new BadRequestException('Invalid month');

 return result;
}

@Controller('hr/self-service')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles(
 'SUPER_ADMIN',
 'HR_MANAGER',
 'HR_OFFICER',
 'PAYROLL_MANAGER',
 'PAYROLL_OFFICER',
 'FINANCE_MANAGER',
 'FINANCE_OFFICER',
 'BRANCH_MANAGER',
 'WAREHOUSE_MANAGER',
 'CASHIER',
 'WHOLESALE_MANAGER',
 'WHOLESALE_OFFICER',
 'PROCUREMENT_MANAGER',
 'PROCUREMENT_OFFICER',
 'EXPENSE_OFFICER',
 'EMPLOYEE'
)
export class HrEmployeeSelfServiceController {

 constructor(private db:Db){}

 // All employee identity is derived from the authenticated
 // account. No employee ID supplied by a client is trusted.

 private async employee(actor:Principal){

  const employee=await this.db.hrEmployee.findUnique({
   where:{userId:actor.id},
   select:{
    id:true,
    userId:true,
    employeeNumber:true,
    fullName:true,
    email:true,
    phone:true,
    joiningDate:true,
    employmentType:true,
    status:true,
    locationId:true,
    departmentId:true,
    designationId:true
   }
  });

  if(!employee)
   throw new ForbiddenException(
    'No employee profile is linked to this account'
   );

  if(
   actor.roles.includes('EMPLOYEE')&&
   !['ACTIVE','PROBATION'].includes(employee.status)
  ){
   throw new ForbiddenException(
    'Employee workspace access is no longer active'
   );
  }

  return employee;
 }

 @Get('profile')
 async profile(@CurrentUser() actor:Principal){

  const employee=await this.employee(actor);

  const profile=await this.db.hrEmployee.findUnique({
   where:{id:employee.id},
   select:{
    employeeNumber:true,
    fullName:true,
    email:true,
    phone:true,
    joiningDate:true,
    employmentType:true,
    status:true,
    department:true,
    designation:true,
    location:{
     select:{id:true,name:true}
    },
    manager:{
     select:{
      employeeNumber:true,
      fullName:true
     }
    }
   }
  });

  return serialize(profile);
 }

 @Get('payslips')
 async payslips(
  @CurrentUser() actor:Principal,
  @Query('year') rawYear?:string
 ){

  const employee=await this.employee(actor);
  const selectedYear=year(rawYear);

  const rows=await this.db.hrPayrollEmployee.findMany({
   where:{
    employeeId:employee.id,
    run:{
     period:{year:selectedYear},
     financialSubmission:{
      is:{
       review:{
        is:{
         authorization:{isNot:null}
        }
       }
      }
     }
    }
   },
   select:{
    id:true,
    employeeNumber:true,
    employeeName:true,
    currency:true,
    basicPaisa:true,
    grossPaisa:true,
    deductionPaisa:true,
    netPaisa:true,
    run:{
     select:{
      period:{
       select:{
        year:true,
        month:true,
        startsOn:true,
        endsOn:true
       }
      },
      financialSubmission:{
       select:{
        review:{
         select:{
          authorization:{
           select:{createdAt:true}
          }
         }
        }
       }
      }
     }
    },
    lines:{
     select:{
      kind:true,
      code:true,
      description:true,
      amountPaisa:true
     }
    },
    salaryPayments:{
     select:{
      amountPaisa:true,
      currency:true,
      method:true,
      paidAt:true
     }
    }
   },
   take:24
  });

  const payslips=rows.map(row=>{

   const paid=row.salaryPayments.reduce(
    (sum,payment)=>sum+payment.amountPaisa,
    BigInt(0)
   );

   return {
    ...row,
    paidPaisa:paid,
    outstandingPaisa:row.netPaisa-paid,
    paymentStatus:
     paid===row.netPaisa?'SETTLED':
     paid>row.netPaisa?'RECONCILIATION_REQUIRED':
     paid>BigInt(0)?'PARTIALLY_PAID':
     'UNPAID'
   };

  });

  payslips.sort(
   (a,b)=>b.run.period.month-a.run.period.month
  );

  return serialize({
   year:selectedYear,
   payslips
  });
 }

 @Get('attendance')
 async attendance(
  @CurrentUser() actor:Principal,
  @Query('year') rawYear?:string,
  @Query('month') rawMonth?:string
 ){

  const employee=await this.employee(actor);

  const y=year(rawYear);
  const m=month(rawMonth);

  const start=new Date(Date.UTC(y,m-1,1));
  const end=new Date(Date.UTC(y,m,1));

  const rosters=await this.db.hrWorkRoster.findMany({
   where:{
    employeeId:employee.id,
    workDate:{gte:start,lt:end}
   },
   orderBy:{workDate:'asc'},
   select:{
    id:true,
    workDate:true,
    scheduledStart:true,
    scheduledEnd:true,
    breakMinutes:true,
    r13b_HrAttendancePunch_rosterId:{
     select:{
      kind:true,
      occurredAt:true
     }
    },
    r13b_HrAttendanceReview_rosterId:{
     select:{
      checkIn:true,
      checkOut:true,
      workedMinutes:true,
      lateMinutes:true,
      earlyMinutes:true,
      overtimeMinutes:true,
      approvedOvertimeMinutes:true
     }
    }
   }
  });

  const effectiveAttendance=await this.db.$queryRaw<Row[]>`
   SELECT *
   FROM "HrEffectiveAttendance"
   WHERE "employeeId"=${employee.id}::uuid
    AND "workDate">=${start}::date
    AND "workDate"<${end}::date
   ORDER BY "workDate","scheduledStart"
  `;

  return serialize({
   year:y,
   month:m,
   rosters,
   effectiveAttendance,
   attendanceBasis:'EFFECTIVE_ATTENDANCE_REGISTER'
  });
 }

 @Get('leave')
 async leave(
  @CurrentUser() actor:Principal,
  @Query('year') rawYear?:string
 ){

  const employee=await this.employee(actor);
  const y=year(rawYear);

  const start=new Date(Date.UTC(y,0,1));
  const end=new Date(Date.UTC(y+1,0,1));

  const [entitlements,applications]=await this.db.$transaction([

   this.db.hrLeaveEntitlement.findMany({
    where:{
     employeeId:employee.id,
     year:y
    },
    select:{
     id:true,
     leaveTypeId:true,
     year:true,
     days:true,
     rel_leaveTypeId:{
      select:{
       code:true,
       name:true,
       paid:true
      }
     }
    }
   }),

   this.db.hrLeaveApplication.findMany({
    where:{
     employeeId:employee.id,
     startDate:{gte:start,lt:end}
    },
    orderBy:{createdAt:'desc'},
    select:{
     id:true,
     leaveTypeId:true,
     startDate:true,
     endDate:true,
     days:true,
     reason:true,
     createdAt:true,
     rel_leaveTypeId:{
      select:{code:true,name:true}
     },
     r13b_LeaveDecision_applicationId:{
      select:{
       decision:true,
       createdAt:true
      }
     },
     cancellations:{
      select:{
       decision:{
        select:{decision:true}
       }
      }
     }
    }
   })

  ],{isolationLevel:'RepeatableRead'});

  const requests=applications.map(application=>{

   const cancelled=application.cancellations.some(
    cancellation=>
     cancellation.decision?.decision==='APPROVED'
   );

   return {
    ...application,
    status:cancelled?'CANCELLED':
     application.r13b_LeaveDecision_applicationId
      ?.decision||'PENDING'
   };

  });

  const allocations=entitlements.map(entitlement=>{

   const related=requests.filter(
    request=>
     request.leaveTypeId===entitlement.leaveTypeId
   );

   const approvedDays=related
    .filter(request=>request.status==='APPROVED')
    .reduce((sum,request)=>sum+request.days,0);

   const pendingDays=related
    .filter(request=>request.status==='PENDING')
    .reduce((sum,request)=>sum+request.days,0);

   return {
    ...entitlement,
    currentAllocationDays:entitlement.days,
    approvedDays,
    pendingDays,
    remainingDays:entitlement.days-approvedDays,
    projectedRemainingDays:
     entitlement.days-approvedDays-pendingDays,
    balanceReconciled:approvedDays<=entitlement.days
   };

  });

  return serialize({
   year:y,
   allocations,
   applications:requests,
   balanceBasis:'CURRENT_ENTITLEMENT_NET_APPROVED_LEAVE'
  });
 }

 @Post('leave-applications')
 async requestLeave(
  @CurrentUser() actor:Principal,
  @Body() body:Row
 ){

  const employee=await this.employee(actor);

  if(!['ACTIVE','PROBATION'].includes(employee.status))
   throw new ForbiddenException(
    'Employee is not eligible for leave requests'
   );

  if(!body||typeof body!=='object')
   throw new BadRequestException('Invalid leave request');

  // Reuse the existing workforce application service.
  // Employee identity is supplied exclusively by the server.
  // Do not grant HR or administrator roles.

  const selfScopedActor:Principal={
   ...actor,
   roles:[],
   locations:[employee.locationId]
  };

  const workforce=new HrWorkforceResolutionController(
   this.db
  );

  return serialize(
   await workforce.application(
    selfScopedActor,
    {
     employeeId:employee.id,
     leaveTypeId:body.leaveTypeId,
     startDate:body.startDate,
     endDate:body.endDate,
     reason:body.reason
    }
   )
  );
 }

 @Get('documents')
 async documents(@CurrentUser() actor:Principal){

  const employee=await this.employee(actor);

  const documents=await this.db.hrSecureDocument.findMany({
   where:{employeeId:employee.id},
   orderBy:{createdAt:'desc'},
   select:{
    id:true,
    documentType:true,
    byteLength:true,
    createdAt:true
   }
  });

  return {
   documents,
   contentDownloadEnabled:/^[a-f0-9]{64}$/i.test(
    process.env.HR_DATA_ENCRYPTION_KEY||''
   )
  };
 }

 @Get('documents/download/:id')
 @Header('Cache-Control','private, no-store')
 async downloadDocument(
  @CurrentUser() actor:Principal,
  @Param('id') documentId:string
 ){

  if(
   !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(documentId)
  ){
   throw new BadRequestException('Invalid document identifier');
  }

  return this.db.$transaction(async tx=>{

   const employee=await tx.hrEmployee.findUnique({
    where:{userId:actor.id},
    select:{id:true,status:true}
   });

   if(
    !employee||
    !['ACTIVE','PROBATION'].includes(employee.status)
   ){
    throw new ForbiddenException(
     'Employee document access unavailable'
    );
   }

   const row=await tx.hrSecureDocument.findFirst({
    where:{
     id:documentId,
     employeeId:employee.id
    }
   });

   if(!row){
    throw new ForbiddenException(
     'Employee document access unavailable'
    );
   }

   const file=decrypt(
    row.encryptedContent,
    employee.id+':secure-document:'+row.id
   );

   const jpeg=file.length>=4&&
    file[0]===255&&file[1]===216&&file[2]===255;

   const png=file.length>=8&&
    file.subarray(0,8).equals(
     Buffer.from([137,80,78,71,13,10,26,10])
    );

   if(
    file.length!==row.byteLength||
    (!jpeg&&!png)
   ){
    throw new ConflictException(
     'Stored document integrity verification failed'
    );
   }

   await tx.hrLifecycleEvent.create({
    data:{
     actorId:actor.id,
     entityType:'DOCUMENT',
     entityId:row.id,
     action:'EMPLOYEE_SELF_SERVICE_DOCUMENT_DOWNLOADED'
    }
   });

   return {
    content:file.toString('base64'),
    filename:'employee-document-'+row.id+
     (jpeg?'.jpg':'.png'),
    contentType:jpeg?'image/jpeg':'image/png'
   };

  },{isolationLevel:'Serializable'});

 }

 @Get('dashboard')
 async dashboard(@CurrentUser() actor:Principal){

  const employee=await this.employee(actor);

  const today=new Date(
   new Date(Date.now()+5*3600000)
    .toISOString().slice(0,10)+'T00:00:00.000Z'
  );

  const [nextShift,leaveRequests]=await Promise.all([

   this.db.hrWorkRoster.findFirst({
    where:{
     employeeId:employee.id,
     workDate:{gte:today},
     scheduledEnd:{gt:new Date()}
    },
    orderBy:{scheduledStart:'asc'},
    select:{
     workDate:true,
     scheduledStart:true,
     scheduledEnd:true
    }
   }),

   this.db.hrLeaveApplication.count({
    where:{
     employeeId:employee.id,
     r13b_LeaveDecision_applicationId:{is:null}
    }
   })

  ]);

  return serialize({
   employee,
   nextShift,
   pendingLeaveRequests:leaveRequests,
   canRequestLeave:
    ['ACTIVE','PROBATION'].includes(employee.status)
  });
 }

}