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

Not written yet (Task 4).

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
