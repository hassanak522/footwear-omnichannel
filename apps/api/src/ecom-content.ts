import {Body,Controller,Get,Header,Post,Req,UseGuards,NotFoundException} from '@nestjs/common';
import {IsUUID,IsIn,IsInt,Min,Max,IsArray,ArrayMaxSize} from 'class-validator';
import {Db} from './db';
import {EcomPrincipal,EcomSessionGuard} from './ecom-foundation';
import {EcomOrders,ensure,member} from './ecom-orders';
import {write} from './ecom-cod';

class Revision {
  @IsUUID('4') requestId!:string;
  @IsInt() @Min(0) @Max(2147483646) version!:number;
  @IsIn(['SAVE','RELEASE','WITHDRAW']) operation!:string;
  @IsArray() @ArrayMaxSize(60) blocks!:unknown[];
}
function clean(raw:unknown){
  ensure(raw&&typeof raw==='object'&&!Array.isArray(raw),'Invalid content');
  const item=raw as Record<string,unknown>;
  const field=(key:string,max:number)=>{
    const x=item[key];
    ensure(typeof x==='string'&&x.length<=max&&!/[<>\x00-\x08\x0b\x0c\x0e-\x1f]/.test(x),'Check '+key);
    return x.trim();
  };
  const kind=field('kind',20),title=field('title',120),copy=field('copy',1200),link=field('link',240),label=field('label',40);
  const image=field('image',1024),alt=field('alt',160),start=field('start',24),end=field('end',24);
  ensure(title&&['Banner','Collection','Promotion','Announcement','Media'].includes(kind),'Check title or type');
  ensure(!!link===!!label&&(!link||/^\/(?!\/)[a-zA-Z0-9_/-]*(?:\?[a-zA-Z0-9_=&-]+)?$/.test(link)),'Use a store-relative link');
  ensure(!image||(/^https:\/\/(?:royal-step-n\.vercel\.app|res\.cloudinary\.com)\/[a-zA-Z0-9_.,%/-]+\.(?:jpg|jpeg|webp|png|avif)$/i.test(image)&&alt),'Check image or alt text');
  ensure(kind!=='Media'||image,'Media needs an image');
  for(const v of [start,end])if(v)ensure(/^20\d\d-\d\d-\d\dT\d\d:\d\d$/.test(v)&&Number.isFinite(Date.parse(v+'Z'))&&new Date(v+'Z').toISOString().slice(0,16)===v,'Invalid schedule');
  ensure(!start||!end||start<end,'End must be later than start');
  const ids=item.ids;
  ensure(Array.isArray(ids)&&ids.length<=30&&ids.every(x=>typeof x==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(x))&&new Set(ids).size===ids.length,'Invalid selection');
  return {kind,title,copy,link,label,image,alt,start,end,ids:ids as string[]};
}
type Partner={ecom:EcomPrincipal};
@Controller('ecom/content')
@UseGuards(EcomSessionGuard)
export class EcomContentController {
  constructor(private readonly orders:EcomOrders){}
  @Get() @Header('Cache-Control','private, no-store')
  read(@Req() r:Partner){
    return this.orders.run(async tx=>{
      await member(tx,r.ecom);
      return await tx.ecomContent.findUnique({where:{businessId:r.ecom.businessId},
        select:{version:true,draft:true,released:true,releasedVersion:true,updatedAt:true}})
        ??{version:0,draft:[],released:[],releasedVersion:0};
    });
  }
  @Post() @Header('Cache-Control','private, no-store')
  revise(@Req() r:Partner,@Body() d:Revision){
    const p=r.ecom,businessId=p.businessId;
    return this.orders.run(tx=>write(tx,p,d,'CONTENT',async()=>{
      const prior=await tx.ecomContent.findUnique({where:{businessId}});
      ensure((prior?.version??0)===d.version,'Refresh your draft');
      const version=d.version+1,op=d.operation;
      ensure(op==='SAVE'||(prior&&d.blocks.length===0),'Save the draft first');
      const draft=(op==='SAVE'?d.blocks:(prior!.draft as unknown[])).map(clean);
      ensure(Buffer.byteLength(JSON.stringify(draft))<=54000,'Content too large');
      if(op!=='WITHDRAW'){
        const ids=[...new Set(draft.flatMap(x=>x.ids))];
        if(ids.length)ensure(await tx.ecomListing.count({where:{businessId,id:{in:ids},
          ...(op==='RELEASE'?{published:true,variant:{active:true,product:{active:true}}}:{})}})===ids.length,'Review selected listings');
      }
      if(op==='RELEASE')ensure(draft.some(x=>x.kind!=='Media'),'No display content');
      const data={version,draft,...(op==='SAVE'?{}:{released:op==='RELEASE'?draft:[],releasedVersion:op==='RELEASE'?version:0})};
      if(!prior)await tx.ecomContent.create({data:{businessId,version,draft,released:[],releasedVersion:0}});
      else ensure((await tx.ecomContent.updateMany({where:{businessId,version:d.version},data})).count===1,'Concurrent edit');
      await tx.ecomAuditEvent.create({data:{businessId,actorId:p.memberId,action:'ECOM_CONTENT_'+op,
        entityType:'EcomContent',entityId:businessId,details:{version,blocks:draft.length,requestId:d.requestId}}});
      return {version};
    }));
  }
}
@Controller('ecom/public/content')
export class EcomPublicContentController {
  constructor(private readonly db:Db){}
  @Get() @Header('Cache-Control','no-store')
  async list(){
    if(process.env.ECOM_PUBLIC_CONTENT_ENABLED!=='true'||process.env.ECOM_PUBLIC_CATALOG_ENABLED!=='true'||
      process.env.ECOM_CATALOG_ENABLED!=='true')throw new NotFoundException();
    const record=await this.db.ecomContent.findFirst({where:{business:{code:'WALKIFY-ECOM',active:true,currency:'PKR'}},
      select:{businessId:true,released:true}});
    if(!record)return {items:[]};
    const now=Date.now();
    const blocks=(record.released as unknown[]).map(clean).filter(b=>b.kind!=='Media'&&
      (!b.start||Date.parse(b.start+':00+05:00')<=now)&&(!b.end||now<Date.parse(b.end+':00+05:00')));
    const ids=blocks.flatMap(b=>b.ids);
    const valid=new Set((await this.db.ecomListing.findMany({where:{businessId:record.businessId,id:{in:ids},
      published:true,warehouse:{active:true,type:'WAREHOUSE'},variant:{active:true,product:{active:true}}},select:{id:true}})).map(l=>l.id));
    return {items:blocks.filter(b=>!b.ids.length||b.ids.some(id=>valid.has(id))).map(b=>({
      kind:b.kind,title:b.title,copy:b.copy,link:b.link,label:b.label,image:b.image,alt:b.alt,ids:b.ids.filter(id=>valid.has(id))}))};
  }
}
