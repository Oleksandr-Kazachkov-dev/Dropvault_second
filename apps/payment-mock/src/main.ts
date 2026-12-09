import { readFileSync } from 'node:fs';
import { createMockServer } from './server.js';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

const secret = readFileSync(required('WEBHOOK_SECRET_FILE'), 'utf8').trim();
if (!secret) throw new Error('The webhook secret file is empty');

const port = Number(process.env.PORT ?? 4300);

const server = createMockServer({
  webhookUrl: required('WEBHOOK_URL'),
  secret,
  publicUrl: (process.env.PUBLIC_URL ?? `http://127.0.0.1:${port}`).replace(/\/$/, ''),
  // The control routes let a caller make the mock send any event it signs for a registered payment: only for the proof tests and demos.
  verifyMode: process.env.VERIFY_MODE === 'true',
  slowDelayMs: 15_000,
  retryDelaysMs: [1000, 2000, 4000],
});

// Bound to all interfaces inside the container; compose publishes the port on 127.0.0.1 only.
server.listen(port, '0.0.0.0');
