import type { DropState } from '../ui';

export type Role = 'player' | 'admin';

export interface SessionUser {
  id: string;
  username: string;
  role: Role;
}

export interface Game {
  id: string;
  slug: string;
  name: string;
}

export type Category = 'currency_pack' | 'skin' | 'bundle' | 'battle_pass';

export const CATEGORY_LABELS: Record<Category, string> = {
  currency_pack: 'Currency pack',
  skin: 'Skin',
  bundle: 'Bundle',
  battle_pass: 'Battle pass',
};

export interface Offer {
  id: string;
  name: string;
  game: Game;
  category: Category;
  priceCents: number;
  currency: 'USD';
  stockType: 'pooled' | 'numbered';
  stock: number;
  available: number;
  reserved: number;
  sold: number;
  perPlayerLimit: number;
  opensAt: string;
  endsAt: string;
  state: DropState;
}

/** One page of offers. `skewMs` is server time minus browser time, measured when the response arrived. */
export interface OfferPage {
  items: Offer[];
  page: number;
  pageSize: number;
  total: number;
  serverNow: string;
  skewMs: number;
}

/** One offer with the server clock offset, measured when the response arrived. */
export interface OfferDetail extends Offer {
  serverNow: string;
  skewMs: number;
}

export interface UnitView {
  serial: number;
  state: 'free' | 'reserved' | 'sold';
  /** True when the signed-in player holds this serial in a live reservation. */
  mine: boolean;
}

export interface UnitWindow {
  units: UnitView[];
  from: number;
  to: number;
  serverNow: string;
}

export interface Reservation {
  id: string;
  offerId: string;
  quantity: number;
  status: 'active' | 'confirmed' | 'expired';
  expiresAt: string;
  serials: number[];
  /** The gift recipient's username, or null when the buyer keeps the units. */
  recipient: string | null;
  serverNow: string;
  skewMs: number;
}

export interface ReserveInput {
  quantity?: number;
  serials?: number[];
  recipient?: string;
}

export type PaymentStatus = 'pending' | 'succeeded' | 'failed' | 'refund_required';

export interface Payment {
  status: PaymentStatus;
  orderId?: string;
  receiptId?: string;
}

export interface OfferSummary {
  id: string;
  name: string;
  game: string;
}

export interface Purchase {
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

export interface Receipt {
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
