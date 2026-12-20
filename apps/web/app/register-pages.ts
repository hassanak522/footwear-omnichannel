
// Preserve existing array responses and retrieve all register pages.

export async function readRegisterPages(
 read:(path:string)=>Promise<any>,
 base:string,
 pageSize:number
):Promise<any[]>{

 const rows:any[]=[];
 const ids=new Set<string>();
 let after='';

 for(;;){
  const data=await read(
   base+(after
    ?(base.includes('?')?'&':'?')+
      'after='+encodeURIComponent(after)
    :'')
  );

  if(!Array.isArray(data)||data.length>pageSize){
   throw new Error('Invalid register response');
  }

  for(const row of data){
   if(!row||typeof row.id!=='string'||ids.has(row.id)){
    throw new Error(
     'Register changed or pagination unavailable. Refresh and retry.'
    );
   }

   ids.add(row.id);
   rows.push(row);
  }

  if(data.length<pageSize)return rows;

  after=data[data.length-1].id;
 }
}
