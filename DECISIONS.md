# DropVault decisions

Seven decisions from section 4 of the brief, each with the options considered, the choice and the
trade-off accepted. Sections marked "not written yet" are filled by the task named next to them;
the final documentation task checks every statement here against the code.

## 1. Inventory model

**Question.** A counter, one row per unit, a reservation ledger, or a mix? Does the answer differ for
pooled and numbered stock?

**Options considered**

| Option | For | Against |
|---|---|---|
| Counter only (`stock`, `reserved`, `sold` on the offer) | One row, O(1), trivial to reason about | Cannot say *which* serial a player holds, so numbered stock is impossible |
| One row per unit for everything | One model for both stock types | A pooled drop of 5,000 units writes 5,000 rows per sale burst and the hot path scans for free rows |
| Reservation ledger only (sum rows to get availability) | Full history, no counters to drift | Availability becomes an aggregate over a hot table; the "never oversell" rule has to be re-derived on every read |
| Mix: counters on the offer plus unit rows for numbered stock plus a reservation ledger | Each stock type pays only for what it needs; the database can enforce the rule | Two places to keep in step for numbered stock |

**Choice: the mix.**

- Every offer carries `stock`, `reserved` and `sold`. Available stock is `stock - sold - reserved`.
  `CHECK (reserved >= 0 AND sold >= 0 AND sold + reserved <= stock)` makes overselling impossible at the
  database, whatever the application, Redis or a second api instance does.
- **Pooled** offers use the counters only. No unit rows exist.
- **Numbered** offers also get one `units` row per serial, `free | reserved | sold`, unique on
  `(offer_id, serial)`. `CHECK ((status = 'free') = (reservation_id IS NULL))` means a free serial has no
  holder and a held or sold serial always names one. A serial therefore sits in at most one reservation.
- `reservations` is the ledger of holds: buyer, recipient, quantity (1 to 10), status
  `active | confirmed | expired`, `expires_at`. A sold serial keeps its `reservation_id`, so every sold unit
  traces to the purchase that took it.
- The counters and the unit rows of one offer change in the same transaction, and only inside the
  inventory module (see decision 2 for how).

**Trade-off accepted.** For numbered stock the counters and the unit rows describe the same fact twice.
The counters make availability one cheap read and carry the constraint; the unit rows carry identity.
The duplication is kept honest by moving both in one transaction and by tests that compare them. A pooled
drop concentrates its writes on one offer row; that is acceptable at this scale and is the first thing the
scale write-up addresses.

## 2. Concurrency control

Not written yet (Task 5). Will also record the single lock order used everywhere and the maximum quantity
per reservation.

## 3. Reservation state and expiry

Not written yet (Task 5).

## 4. Webhook handling

Not written yet (Task 7).

## 5. Late payment

Not written yet (Task 7).

## 6. Caching

**Question.** What is cached, where, with what TTL and invalidation, and what must never be cached while
a drop is live?

**Options considered**

| Option | For | Against |
|---|---|---|
| No cache, PostgreSQL only | Nothing can be stale | Every catalog filter and text search hits the database during a drop |
| Cache the whole catalog response, counters included, with a short TTL | Fewest database reads | A buyer can be shown "12 left" or "live" for seconds after the last unit went; the UI then lies |
| Keep live counters in Redis, updated on every reserve and release | Fast availability reads | A second copy of stock that can drift or be lost; correctness would start to depend on Redis |
| Cache static rows only, read counters live from PostgreSQL | Search and filter work is cached; nothing that decides "can I buy" is | Every list request still makes one small indexed read for the counters |

**Choice: cache static rows only; counters and state are always live.**

- **Cached (Redis):** for one combination of filters, the matching offers' static fields: id, name, game,
  category, price, stock type, opening and end time. Key `catalog:v{version}:{sha1(normalized filters)}`,
  TTL 60 s. Games, search text, category, price range and opening-time range are part of the key; drop state
  and paging are not, because they are applied after the counters are known.
- **Never cached:** `stock`, `reserved`, `sold`, `available`, the per-player limit, the drop state, the state
  of any serial, and anything about a user. The list request reads these for the matching ids with one
  `id = ANY(...)` query and computes the state from the injected clock on every request, so a hold or a sale
  shows up in the next response. Reservation and payment code never reads this cache.
- **Invalidation:** `catalog:version` is incremented when something that changes a static field is written
  (the demo-drops script does it; the back office does it when it creates or edits a drop). Old keys are never
  deleted; they stop being read and expire after 60 s. A static field edited directly in the database without a
  version bump is stale for at most 60 s.
- **Redis down, slow or empty:** every cache call has a 200 ms limit and no offline queue, so a failure is
  immediate. The request falls back to PostgreSQL, logs one warning per 30 s, and still returns correct data.
  Overselling is prevented by the database constraints (decision 1), so a cache problem can only cost speed.
- **Not covered by this cache:** `GET /offers/:id` and the serial window read PostgreSQL directly.

**Trade-off accepted.** The counter read stays on PostgreSQL for every catalog request. That is a cheap
primary-key lookup and it is the price of never showing stale availability. At the scale of the write-up
below it is one of the first things that gets hot, and the answer there is a read replica or a short-lived,
clearly labelled hint, never a cache that the reserve path trusts.

## 7. Data stores and the consistency guarantees relied on

**Question.** Which data stores, and which consistency guarantees does the design lean on?

**Options considered**

| Option | For | Against |
|---|---|---|
| PostgreSQL only | One store, one transaction boundary, constraints enforce the rules | All reads and writes hit one primary |
| PostgreSQL plus Redis counters on the hot path | Very fast reservation attempts | Two stores that can disagree; correctness would depend on Redis being warm and not restarted |
| Redis as the primary with Lua scripts | Fastest single-key atomicity | Weak durability story, no relational constraints, payments and orders do not belong there |
| A key-value store such as DynamoDB | Horizontal scale with conditional writes | Multi-item invariants (reservation + stock + payment + order) need transaction limits and a different model |

**Choice: PostgreSQL 16 is the source of truth; Redis is only a cache.**

- PostgreSQL holds stock, reservations, per-player limits, payments, webhook events, orders, receipts,
  gifts, sessions and settings. Redis holds data that can be lost or rebuilt without affecting correctness
  (decision 6). If Redis is empty, stale or down, requests still give correct answers from PostgreSQL.
- **Guarantees relied on:**
  - `READ COMMITTED` (the PostgreSQL default) plus conditional `UPDATE ... WHERE` and row locks, rather
    than `SERIALIZABLE`, so no retry loop is needed for the hot path.
  - `CHECK`, `UNIQUE`, `NOT NULL` and foreign keys as the last line of defence: stock counters, serial
    uniqueness, one payment per reservation, one order per payment and per reservation, one row per
    webhook event id.
  - Advisory transaction locks for rules that span rows (the per-recipient limit, migrations, seeding).
  - Business time comes from the application's injected clock. No table has a `now()` default, and every
    `created_at` and `updated_at` is written by the application.
- **Connections.** Each api instance uses a pool of at most 20 connections; the PostgreSQL default of 100
  allows about four instances before a pooler such as RDS Proxy or PgBouncer is needed. A caller that cannot
  get a connection within 10 seconds fails instead of hanging.
- **Schema changes** go through ordered SQL migrations, each with a `.down.sql`, applied inside a
  transaction that holds an advisory lock so replicas starting together cannot race.

**Trade-off accepted.** One PostgreSQL primary is the throughput ceiling and a single point of failure for
writes. For this scope that buys one transaction boundary and constraints that make the invariants
checkable; the scale write-up says what changes first when that ceiling is reached.

## Written KPIs

Not written yet (Task 14).

## Scale write-up

Not written yet (Task 14).

## AI workflow

Not written yet (Task 14).
