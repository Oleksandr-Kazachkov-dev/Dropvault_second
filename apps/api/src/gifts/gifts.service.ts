import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import type { SessionUser } from '../auth/session-user.js';
import { hashToken, newToken } from '../auth/token.js';
import { ClockService } from '../clock/clock.service.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { PG_POOL } from '../db/database.module.js';
import { ApiError } from '../http/api-error.js';
import { type PurchaseView, PurchasesService } from '../purchases/purchases.service.js';
import { type GiftMail, Mailer } from './mailer.js';

/** A gift just created in the confirmation transaction. It carries the plain token, which exists nowhere else. */
export interface NewGift {
  orderId: string;
  token: string;
  expiresAt: Date;
  buyer: string;
  recipient: string;
  offerName: string;
  quantity: number;
}

export interface ConfirmedOrder {
  id: string;
  buyerId: string;
  recipientId: string;
  offerId: string;
  quantity: number;
}

@Injectable()
export class GiftsService {
  private readonly logger = new Logger(GiftsService.name);

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly clock: ClockService,
    private readonly mailer: Mailer,
    private readonly purchases: PurchasesService,
  ) {}

  /**
   * Write the gift row for a confirmed order inside the confirmation transaction, so there is never a paid gift
   * without a claim link or a claim link without a paid gift. Only the sha256 of the token is stored.
   */
  async createGift(client: PoolClient, order: ConfirmedOrder, now: Date): Promise<NewGift> {
    const token = newToken();
    const expiresAt = new Date(now.getTime() + this.config.giftClaimTtlMs);
    await client.query(
      'INSERT INTO gifts (order_id, recipient_id, token_hash, expires_at, created_at) VALUES ($1::uuid, $2::uuid, $3::text, $4::timestamptz, $5::timestamptz)',
      [order.id, order.recipientId, hashToken(token), expiresAt.toISOString(), now.toISOString()],
    );
    const names = await client.query<{ buyer: string; recipient: string; offer: string }>(
      'SELECT b.username AS buyer, r.username AS recipient, f.name AS offer FROM users b, users r, offers f WHERE b.id = $1::uuid AND r.id = $2::uuid AND f.id = $3::uuid',
      [order.buyerId, order.recipientId, order.offerId],
    );
    const found = names.rows[0] as { buyer: string; recipient: string; offer: string };
    return { orderId: order.id, token, expiresAt, buyer: found.buyer, recipient: found.recipient, offerName: found.offer, quantity: order.quantity };
  }

  /**
   * Send the claim link. Called after the transaction has committed and not awaited: the provider's webhook is
   * answered without waiting for a mail server, and a mail that fails never undoes a paid order.
   */
  deliver(gift: NewGift): void {
    const base = this.config.webPublicUrl;
    if (!base) {
      this.logger.error(`gift mail skipped for order ${gift.orderId}: WEB_PUBLIC_URL is not set`);
      return;
    }
    const mail: GiftMail = {
      // Players have no stored email in this demo; the catcher accepts any address.
      to: `${gift.recipient}@players.dropvault.test`,
      buyer: gift.buyer,
      offerName: gift.offerName,
      quantity: gift.quantity,
      claimUrl: `${base}/claim/${gift.token}`,
      expiresAt: gift.expiresAt,
    };
    // SHORTCUT: sent once and not retried. A lost mail leaves the gift visible in the recipient's My purchases.
    // Add an outbox table and a worker if losing a mail ever matters. Only the error's name is logged, never the
    // message or the mail, so the token cannot reach a log line.
    this.mailer.sendGiftMail(mail).catch((error: unknown) => {
      this.logger.error(`gift mail failed for order ${gift.orderId} (${error instanceof Error ? error.name : 'unknown error'})`);
    });
  }

  /**
   * Claim a gift. One conditional UPDATE decides: right recipient, not claimed yet, not expired. Of any number of
   * parallel claims exactly one changes the row. A refusal is explained by a follow-up read.
   */
  async claim(user: SessionUser, token: string): Promise<{ claimedAt: string; purchase: PurchaseView }> {
    const now = await this.clock.now();
    const hash = hashToken(token);
    const claimed = await this.pool.query<{ order_id: string }>(
      `UPDATE gifts SET claimed_at = $3::timestamptz
       WHERE token_hash = $1::text AND recipient_id = $2::uuid AND claimed_at IS NULL AND expires_at > $3::timestamptz
       RETURNING order_id`,
      [hash, user.id, now.toISOString()],
    );
    const orderId = claimed.rows[0]?.order_id;
    if (!orderId) {
      const found = await this.pool.query<{ recipient_id: string; claimed_at: Date | null }>('SELECT recipient_id, claimed_at FROM gifts WHERE token_hash = $1::text', [hash]);
      const gift = found.rows[0];
      // Someone else's gift looks exactly like a token that does not exist.
      if (!gift || gift.recipient_id !== user.id) throw new ApiError(404, 'GIFT_NOT_FOUND', 'Gift not found');
      if (gift.claimed_at) throw new ApiError(410, 'GIFT_ALREADY_CLAIMED', 'This gift has already been claimed');
      throw new ApiError(410, 'GIFT_EXPIRED', 'This gift link has expired');
    }
    const [purchase] = await this.purchases.list(user.id, orderId);
    return { claimedAt: now.toISOString(), purchase: purchase as PurchaseView };
  }
}
