import { createHmac } from 'node:crypto';

/**
 * The value of the `DropVault-Signature` header: `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`.
 * The api verifies exactly this scheme before it changes anything (`isValidSignature` in
 * apps/api/src/payments/webhook-signature.ts); keep the two in step.
 */
export function signatureHeader(secret: string, timestampSeconds: number, rawBody: string): string {
  const mac = createHmac('sha256', secret).update(`${timestampSeconds}.${rawBody}`).digest('hex');
  return `t=${timestampSeconds},v1=${mac}`;
}
