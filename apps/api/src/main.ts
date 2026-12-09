import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';

async function bootstrap(): Promise<void> {
  // rawBody keeps the exact bytes of each request, which the webhook signature is computed over.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });
  app.disable('x-powered-by');
  app.enableShutdownHooks();
  // Bound to all interfaces inside the container; compose publishes the port on 127.0.0.1 only.
  await app.listen(Number(process.env.PORT ?? 4200), '0.0.0.0');
}

await bootstrap();
