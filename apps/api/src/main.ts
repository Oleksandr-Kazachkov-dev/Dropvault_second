import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();
  // Bound to all interfaces inside the container; compose publishes the port on 127.0.0.1 only.
  await app.listen(Number(process.env.PORT ?? 4200), '0.0.0.0');
}

await bootstrap();
