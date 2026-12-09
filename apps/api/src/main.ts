import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';

async function bootstrap(): Promise<void> {
  // rawBody keeps the exact bytes of each request, which the webhook signature is computed over.
  const app = await NestFactory.create(AppModule, { rawBody: true });
  app.enableShutdownHooks();
  // Bound to all interfaces inside the container; compose publishes the port on 127.0.0.1 only.
  await app.listen(Number(process.env.PORT ?? 4200), '0.0.0.0');
}

await bootstrap();
