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
