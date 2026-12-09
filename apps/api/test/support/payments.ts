import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Player, World } from './world.js';

/** A stand-in payment provider that accepts every checkout, so tests post the webhooks themselves. */
export async function startFakeProvider(): Promise<{ url: string; close(): Promise<void> }> {
  const server: Server = createServer((request, response) => {
    request.resume();
    request.on('end', () => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ payUrl: 'http://pay.test/pay/x' })));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** Post a signed webhook event the way the provider does and return the HTTP status. */
export async function postWebhook(world: World, secret: string, event: object): Promise<number> {
  const raw = JSON.stringify(event);
  const t = Math.floor(world.clock.systemNow().getTime() / 1000);
  const signature = `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}`;
  const response = await fetch(`${world.url}/webhooks/payment`, { method: 'POST', headers: { 'content-type': 'application/json', 'dropvault-signature': signature }, body: raw });
  return response.status;
}

/** The buyer reserves and starts checkout; returns the payment id and what the provider would be told to charge. */
export async function checkout(world: World, buyer: Player, offerId: string, body: { quantity: number; recipient?: string }, priceCents: number): Promise<{ paymentId: string; amountCents: number }> {
  const held = await world.reserve(buyer.token, offerId, body);
  if (held.status !== 201) throw new Error(`reserve failed: ${JSON.stringify(held.json)}`);
  const paid = await world.call('POST', `/reservations/${String(held.json.data?.id)}/checkout`, buyer.token, {});
  if (paid.status !== 201) throw new Error(`checkout failed: ${JSON.stringify(paid.json)}`);
  return { paymentId: String(paid.json.data?.paymentId), amountCents: body.quantity * priceCents };
}
