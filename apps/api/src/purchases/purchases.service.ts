import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import { PG_POOL } from '../db/database.module.js';
import { ApiError } from '../http/api-error.js';

export interface OfferSummary {
  id: string;
  name: string;
  game: string;
}

export interface PurchaseView {
  orderId: string | null;
  paymentId: string;
  status: 'confirmed' | 'refund_required';
  offer: OfferSummary;
  quantity: number;
  serials: number[];
  amountCents: number;
  currency: string;
  createdAt: string;
  receiptId: string | null;
  giftFrom?: string;
  giftTo?: string;
}

export interface ReceiptView {
  receiptId: string;
  orderId: string;
  createdAt: string;
  offer: OfferSummary;
  quantity: number;
  serials: number[];
  amountCents: number;
  currency: string;
  buyer: string;
  recipient: string;
}

interface Row {
  order_id: string | null;
  payment_id: string;
  status: 'confirmed' | 'refund_required';
  offer_id: string;
  offer_name: string;
  game_name: string;
  quantity: number;
  amount_cents: number;
  currency: string;
  created_at: Date;
  receipt_id: string | null;
  buyer_id: string;
  recipient_id: string;
  buyer: string;
  recipient: string;
  serials: number[];
}

const RECEIPT_ID = /^[A-Za-z0-9_-]{22}$/;

/** Confirmed orders of a buyer or recipient. The serials are the units the order's reservation holds. */
const ORDERS_SQL = `
  SELECT o.id AS order_id, p.id AS payment_id, 'confirmed' AS status, f.id AS offer_id, f.name AS offer_name, g.name AS game_name,
         o.quantity, p.amount_cents, p.currency, o.created_at, rc.id AS receipt_id,
         o.buyer_id, o.recipient_id, b.username AS buyer, r.username AS recipient,
         COALESCE((SELECT array_agg(u.serial ORDER BY u.serial) FROM units u WHERE u.reservation_id = o.reservation_id), '{}'::int[]) AS serials
  FROM orders o
  JOIN payments p ON p.id = o.payment_id
  JOIN offers f ON f.id = o.offer_id
  JOIN games g ON g.id = f.game_id
  JOIN receipts rc ON rc.order_id = o.id
  JOIN users b ON b.id = o.buyer_id
  JOIN users r ON r.id = o.recipient_id
  WHERE (o.buyer_id = $1::uuid OR o.recipient_id = $1::uuid)
    AND ($2::uuid IS NULL OR o.id = $2::uuid)
    AND ($3::text IS NULL OR rc.id = $3::text)
  ORDER BY o.created_at DESC, o.id`;

/** Payments that arrived after their hold expired. Only the buyer paid, so only the buyer sees them. */
const REFUNDS_SQL = `
  SELECT NULL::uuid AS order_id, p.id AS payment_id, 'refund_required' AS status, f.id AS offer_id, f.name AS offer_name, g.name AS game_name,
         rs.quantity, p.amount_cents, p.currency, p.created_at, NULL::text AS receipt_id,
         p.buyer_id, rs.recipient_id, b.username AS buyer, r.username AS recipient, '{}'::int[] AS serials
  FROM payments p
  JOIN reservations rs ON rs.id = p.reservation_id
  JOIN offers f ON f.id = rs.offer_id
  JOIN games g ON g.id = f.game_id
  JOIN users b ON b.id = p.buyer_id
  JOIN users r ON r.id = rs.recipient_id
  WHERE p.buyer_id = $1::uuid AND p.status = 'refund_required'
  ORDER BY p.created_at DESC, p.id`;

@Injectable()
export class PurchasesService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  /**
   * Everything the player bought or was given, newest first, plus their own payments that need a refund.
   * `orderId` narrows it to one order (used when a gift is claimed).
   */
  async list(userId: string, orderId?: string): Promise<PurchaseView[]> {
    // SHORTCUT: no pagination. The per-offer limit and the number of drops keep one player's list small; page it
    // (created_at, id) if a player can ever own thousands of orders.
    const orders = await this.pool.query<Row>(ORDERS_SQL, [userId, orderId ?? null, null]);
    const refunds = orderId ? { rows: [] as Row[] } : await this.pool.query<Row>(REFUNDS_SQL, [userId]);
    return [...orders.rows, ...refunds.rows].map((row) => toPurchase(row, userId)).sort((x, y) => y.createdAt.localeCompare(x.createdAt));
  }

  /** The receipt, only for the buyer or the recipient. Anyone else gets the same 404 as an id that does not exist. */
  async receipt(userId: string, receiptId: string): Promise<ReceiptView> {
    const row = RECEIPT_ID.test(receiptId) ? (await this.pool.query<Row>(ORDERS_SQL, [userId, null, receiptId])).rows[0] : undefined;
    if (!row?.order_id || !row.receipt_id) throw new ApiError(404, 'RECEIPT_NOT_FOUND', 'Receipt not found');
    return {
      receiptId: row.receipt_id,
      orderId: row.order_id,
      createdAt: row.created_at.toISOString(),
      offer: offerOf(row),
      quantity: row.quantity,
      serials: row.serials,
      amountCents: row.amount_cents,
      currency: row.currency,
      buyer: row.buyer,
      recipient: row.recipient,
    };
  }
}

const offerOf = (row: Row): OfferSummary => ({ id: row.offer_id, name: row.offer_name, game: row.game_name });

function toPurchase(row: Row, userId: string): PurchaseView {
  const gift = row.buyer_id === row.recipient_id ? {} : row.recipient_id === userId ? { giftFrom: row.buyer } : { giftTo: row.recipient };
  return {
    orderId: row.order_id,
    paymentId: row.payment_id,
    status: row.status,
    offer: offerOf(row),
    quantity: row.quantity,
    serials: row.serials,
    amountCents: row.amount_cents,
    currency: row.currency,
    createdAt: row.created_at.toISOString(),
    receiptId: row.receipt_id,
    ...gift,
  };
}
