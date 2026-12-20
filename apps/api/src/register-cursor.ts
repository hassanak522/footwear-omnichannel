
import { BadRequestException } from '@nestjs/common';

export function registerCursor(after?:string):{cursor?:{id:string};skip?:number}{
 if(after===undefined)return {};

 if(
  typeof after!=='string'||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(after)
 ){
  throw new BadRequestException('Invalid register cursor');
 }

 return {cursor:{id:after},skip:1};
}
