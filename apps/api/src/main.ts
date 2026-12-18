import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { AppModule } from './module';
import {Db} from './db';
import {RuntimeConfigurationInterceptor} from './runtime-configuration';
async function bootstrap() {
 const app = await NestFactory.create(AppModule);

 // R10_3D38_RUNTIME_CONFIGURATION
 const jwtSecret=process.env.JWT_SECRET;

 if(!jwtSecret || !jwtSecret.trim()){
  await app.close();
  throw new Error('JWT_SECRET must be configured');
 }

 const port=Number(process.env.PORT || 3001);

 if(!Number.isInteger(port) || port<1 || port>65535){
  await app.close();
  throw new Error('Invalid API PORT configuration');
 }

 app.enableShutdownHooks();

 app.getHttpAdapter().getInstance().disable('x-powered-by');
 app.setGlobalPrefix('api/v1');
 app.useGlobalInterceptors(new RuntimeConfigurationInterceptor(app.get(Db)));
 app.useGlobalPipes(new ValidationPipe({ whitelist:true, forbidNonWhitelisted:true, transform:true }));
 app.enableCors({
  origin: [
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://localhost:5173',
    'http://127.0.0.1:5173'
  ],
  credentials: false
});
 await app.listen(port);
 console.log(`API listening on http://localhost:${process.env.PORT || 3001}/api/v1`);
}
bootstrap();
