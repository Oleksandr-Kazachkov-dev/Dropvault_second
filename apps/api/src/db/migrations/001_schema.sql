-- DropVault schema.
-- Business time comes from the injected clock: no column defaults use now() or CURRENT_TIMESTAMP,
-- so every created_at / updated_at is written by the application from the clock.

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username      text        NOT NULL,
  password_hash text        NOT NULL,
  role          text        NOT NULL,
  created_at    timestamptz NOT NULL,
  updated_at    timestamptz NOT NULL,
  CONSTRAINT users_role_check CHECK (role IN ('player', 'admin')),
  CONSTRAINT users_username_check CHECK (username = lower(username) AND char_length(username) BETWEEN 2 AND 64)
);
CREATE UNIQUE INDEX users_username_key ON users (username);

CREATE TABLE games (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug       text        NOT NULL,
  name       text        NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX games_slug_key ON games (slug);

-- stock, reserved and sold are the counters of decision 1. The CHECK constraints make overselling
-- impossible even if application code, Redis or a second api instance misbehave.
CREATE TABLE offers (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id          uuid        NOT NULL REFERENCES games (id) ON DELETE RESTRICT,
  name             text        NOT NULL,
  category         text        NOT NULL,
  price_cents      integer     NOT NULL,
  stock_type       text        NOT NULL,
  stock            integer     NOT NULL,
  reserved         integer     NOT NULL DEFAULT 0,
  sold             integer     NOT NULL DEFAULT 0,
  per_player_limit integer     NOT NULL,
  opens_at         timestamptz NOT NULL,
  ends_at          timestamptz NOT NULL,
  created_at       timestamptz NOT NULL,
  updated_at       timestamptz NOT NULL,
  CONSTRAINT offers_name_check CHECK (char_length(name) BETWEEN 3 AND 80),
  CONSTRAINT offers_category_check CHECK (category IN ('currency_pack', 'skin', 'bundle', 'battle_pass')),
  CONSTRAINT offers_price_check CHECK (price_cents > 0),
  CONSTRAINT offers_stock_type_check CHECK (stock_type IN ('pooled', 'numbered')),
  CONSTRAINT offers_stock_check CHECK (stock >= 1),
  CONSTRAINT offers_counters_check CHECK (reserved >= 0 AND sold >= 0 AND sold + reserved <= stock),
  CONSTRAINT offers_limit_check CHECK (per_player_limit >= 1),
  CONSTRAINT offers_window_check CHECK (ends_at > opens_at)
);
CREATE INDEX offers_game_id_idx ON offers (game_id);
CREATE INDEX offers_opens_at_idx ON offers (opens_at);

-- A hold on stock. buyer_id pays; recipient_id owns the units and carries the per-player limit.
CREATE TABLE reservations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  offer_id     uuid        NOT NULL REFERENCES offers (id) ON DELETE RESTRICT,
  buyer_id     uuid        NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  recipient_id uuid        NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  quantity     integer     NOT NULL,
  status       text        NOT NULL DEFAULT 'active',
  expires_at   timestamptz NOT NULL,
  created_at   timestamptz NOT NULL,
  updated_at   timestamptz NOT NULL,
  CONSTRAINT reservations_quantity_check CHECK (quantity BETWEEN 1 AND 10),
  CONSTRAINT reservations_status_check CHECK (status IN ('active', 'confirmed', 'expired')),
  CONSTRAINT reservations_expiry_check CHECK (expires_at > created_at)
);
CREATE INDEX reservations_expiry_idx ON reservations (expires_at) WHERE status = 'active';
CREATE INDEX reservations_offer_status_idx ON reservations (offer_id, status);
CREATE INDEX reservations_recipient_offer_idx ON reservations (recipient_id, offer_id);
CREATE INDEX reservations_buyer_id_idx ON reservations (buyer_id);

-- One row per serial of a numbered offer. free <=> no reservation; sold keeps its reservation_id
-- so a sold serial always traces to the purchase that took it.
CREATE TABLE units (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  offer_id       uuid        NOT NULL REFERENCES offers (id) ON DELETE CASCADE,
  serial         integer     NOT NULL,
  status         text        NOT NULL DEFAULT 'free',
  reservation_id uuid        REFERENCES reservations (id) ON DELETE RESTRICT,
  updated_at     timestamptz NOT NULL,
  CONSTRAINT units_serial_check CHECK (serial >= 1),
  CONSTRAINT units_status_check CHECK (status IN ('free', 'reserved', 'sold')),
  CONSTRAINT units_holder_check CHECK ((status = 'free') = (reservation_id IS NULL)),
  CONSTRAINT units_offer_serial_key UNIQUE (offer_id, serial)
);
CREATE INDEX units_free_idx ON units (offer_id, serial) WHERE status = 'free';
CREATE INDEX units_reservation_id_idx ON units (reservation_id) WHERE reservation_id IS NOT NULL;

CREATE TABLE payments (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id uuid        NOT NULL REFERENCES reservations (id) ON DELETE RESTRICT,
  buyer_id       uuid        NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  amount_cents   integer     NOT NULL,
  currency       text        NOT NULL,
  status         text        NOT NULL DEFAULT 'pending',
  created_at     timestamptz NOT NULL,
  updated_at     timestamptz NOT NULL,
  CONSTRAINT payments_reservation_key UNIQUE (reservation_id),
  CONSTRAINT payments_amount_check CHECK (amount_cents > 0),
  CONSTRAINT payments_currency_check CHECK (currency = 'USD'),
  CONSTRAINT payments_status_check CHECK (status IN ('pending', 'succeeded', 'failed', 'refund_required'))
);
CREATE INDEX payments_buyer_id_idx ON payments (buyer_id);

-- Idempotency: the provider's event id is the primary key, so a redelivered event is one row.
CREATE TABLE webhook_events (
  event_id          text PRIMARY KEY,
  payment_id        uuid        NOT NULL REFERENCES payments (id) ON DELETE RESTRICT,
  type              text        NOT NULL,
  payload           jsonb       NOT NULL,
  delivery_count    integer     NOT NULL DEFAULT 1,
  outcome           text        NOT NULL,
  first_received_at timestamptz NOT NULL,
  last_received_at  timestamptz NOT NULL,
  CONSTRAINT webhook_events_type_check CHECK (type IN ('payment.succeeded', 'payment.failed')),
  CONSTRAINT webhook_events_delivery_check CHECK (delivery_count >= 1),
  CONSTRAINT webhook_events_outcome_check CHECK (outcome IN ('applied', 'ignored', 'refund_required', 'mismatch'))
);
CREATE INDEX webhook_events_payment_id_idx ON webhook_events (payment_id);

-- At most one order per payment and per reservation.
CREATE TABLE orders (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id     uuid        NOT NULL REFERENCES payments (id) ON DELETE RESTRICT,
  reservation_id uuid        NOT NULL REFERENCES reservations (id) ON DELETE RESTRICT,
  offer_id       uuid        NOT NULL REFERENCES offers (id) ON DELETE RESTRICT,
  buyer_id       uuid        NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  recipient_id   uuid        NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  quantity       integer     NOT NULL,
  created_at     timestamptz NOT NULL,
  updated_at     timestamptz NOT NULL,
  CONSTRAINT orders_payment_key UNIQUE (payment_id),
  CONSTRAINT orders_reservation_key UNIQUE (reservation_id),
  CONSTRAINT orders_quantity_check CHECK (quantity >= 1)
);
CREATE INDEX orders_buyer_id_idx ON orders (buyer_id);
CREATE INDEX orders_recipient_id_idx ON orders (recipient_id);
CREATE INDEX orders_offer_id_idx ON orders (offer_id);

-- id is 16 random bytes in base64url (22 characters): unguessable and not enumerable.
CREATE TABLE receipts (
  id         text PRIMARY KEY,
  order_id   uuid        NOT NULL REFERENCES orders (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL,
  CONSTRAINT receipts_id_check CHECK (id ~ '^[A-Za-z0-9_-]{22}$'),
  CONSTRAINT receipts_order_key UNIQUE (order_id)
);

-- The claim token is stored as a sha256 hex digest only; the plain token exists in the email.
CREATE TABLE gifts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id     uuid        NOT NULL REFERENCES orders (id) ON DELETE RESTRICT,
  recipient_id uuid        NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  token_hash   text        NOT NULL,
  expires_at   timestamptz NOT NULL,
  claimed_at   timestamptz,
  created_at   timestamptz NOT NULL,
  CONSTRAINT gifts_order_key UNIQUE (order_id),
  CONSTRAINT gifts_token_hash_key UNIQUE (token_hash),
  CONSTRAINT gifts_token_hash_check CHECK (token_hash ~ '^[0-9a-f]{64}$')
);
CREATE INDEX gifts_recipient_id_idx ON gifts (recipient_id);

-- The session cookie value is never stored, only its sha256 hex digest.
CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id    uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  CONSTRAINT sessions_token_hash_check CHECK (token_hash ~ '^[0-9a-f]{64}$')
);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);

CREATE TABLE app_settings (
  key        text PRIMARY KEY,
  value      text        NOT NULL,
  updated_at timestamptz NOT NULL
);
