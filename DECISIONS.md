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
- **Creating a drop** (back office, admin role only) is one transaction: the offer row with its starting
  `stock`, then `InventoryService.createStock`, which creates serials 1..n as `free` for a numbered offer. The
  client cannot send `reserved` or `sold`; they start at zero. A failure in either step leaves no offer, so
  there is never a numbered offer without its serials. Limits checked on the server: price 1 to 1,000,000
  cents; quantity 1 to 100,000 (pooled) or 1 to 10,000 (numbered); per-player limit 1 to 100; name 3 to 80
  characters after trimming; the end strictly after the opening. A drop that is already over can be created
  (the demo and test data need it); drops cannot be edited or deleted in the back office.

**Trade-off accepted.** For numbered stock the counters and the unit rows describe the same fact twice.
The counters make availability one cheap read and carry the constraint; the unit rows carry identity.
The duplication is kept honest by moving both in one transaction and by tests that compare them. A pooled
drop concentrates its writes on one offer row; that is acceptable at this scale and is the first thing the
scale write-up addresses.

## 2. Concurrency control

**Question.** How do we stop two buyers taking the last unit, the same serial, or one player going over the
per-recipient limit, when requests arrive in parallel and several api instances run?

**Options considered**

| Option | For | Against |
|---|---|---|
| In-process mutex or queue | Simple | Useless with two api instances; a restart loses it; invariant 4 forbids it |
| `SERIALIZABLE` transactions with retries | The database proves correctness | Under a drop most attempts conflict and retry; retry storms exactly when load peaks |
| Optimistic version column | No waiting | Same retry storm; every loser redoes the work |
| Read, then `SELECT ... FOR UPDATE`, then write | Familiar | Longer lock hold; the check and the write are separate statements that must be kept in step |
| One conditional `UPDATE` per counter, plus an advisory lock for the limit, plus CHECK constraints | The check and the write are one atomic statement; losers fail fast with a precise reason | The counter row of a hot offer is a serialization point |

**Choice: conditional statements, a per-recipient advisory lock, and the database constraints as the backstop.**

- **Stock counters:** `UPDATE offers SET reserved = reserved + n WHERE id = $1 AND opens_at <= now AND ends_at > now
  AND stock - sold - reserved >= n`. Zero rows means refused; a follow-up read only picks the reason
  (`DROP_NOT_OPEN`, `DROP_ENDED`, `INSUFFICIENT_STOCK`). The row lock on the offer serializes holders of the
  same offer. If this statement were ever wrong, `offers_counters_check` (decision 1) still rejects the write.
- **Serials:** `UPDATE units SET status = 'reserved' ... WHERE serial = ANY($s) AND status = 'free'`. If it
  changes fewer rows than requested, the code throws and the whole transaction rolls back, so a request is
  all or nothing. "Any available" picks the lowest free serials with `FOR UPDATE SKIP LOCKED`.
- **Per-player limit:** `pg_advisory_xact_lock(hashtextextended(recipient || ':' || offer, 0))`, then the
  recipient's held quantity is counted under that lock and compared with the offer's `per_player_limit`.
  Requests for the same recipient and offer queue up; others never wait on each other. The count is
  `confirmed` plus `active and not yet due`, and a gift counts for the recipient, not the buyer.
- **Stock writes live in one module** (`apps/api/src/inventory`). Reservation code decides, inventory code writes.

**One lock order, everywhere.** Every transaction takes locks in this order and skips the ones it does not need:

1. the `webhook_events` row for the event being handled (decision 4)
2. the per-recipient, per-offer advisory lock
3. `reservations` rows
4. the `offers` row
5. `units` rows
6. the `payments` row
7. `orders`, `receipts`, `gifts` (inserts)

Reserve takes 2, then inserts its own new reservation (3), then 4 and 5. Expiry takes 3, then 4 and 5. Payment and
webhook steps (decision 4) slot into the same list. Because every path moves forward through it, no two
transactions can wait on each other in a circle, so the code has no deadlock retry loop. No payment-provider
call is made while any of these locks is held.

**Trade-off accepted.** One offer is one hot row: every hold on a single drop passes through its `offers` row,
so throughput on one drop is bounded by how fast PostgreSQL can update one row (the scale write-up says what
changes first). A request can also see `INSUFFICIENT_STOCK` for a moment while another worker is in the middle
of releasing a due hold, because that hold's row is skipped rather than waited for; retrying succeeds.

## 3. Reservation state and expiry

**Question.** What states does a reservation have, how long does it live, and who releases it when time runs out?

**Rules**

- **States:** `active`, then either `confirmed` (a verified webhook, decision 4) or `expired`. Both are final.
- **Time to live:** `RESERVATION_TTL_SECONDS`, default 420 (7 minutes). `expires_at = now + ttl` is written
  once when the hold is made. Nothing extends or renews it, including a payment in progress.
- **Boundaries:** a hold is active at `expires_at - 1 ms` and due at exactly `expires_at`. A drop is not open
  at `opens_at - 1 ms`, is open at `opens_at`, and is closed at exactly `ends_at`.
- **After the end:** a hold made before `ends_at` keeps its full time to live even if that runs past `ends_at`;
  new holds on an ended drop are refused.
- **Size:** one reservation holds 1 to 10 units (`MAX_QUANTITY` in the code and `reservations_quantity_check` in
  the database). The per-player limit is the real cap; this one only bounds the work and the lock time of a
  single request. A serial request names at most 10 distinct serials.
- **Sold out** means nothing can be reserved right now. It goes back to live when holds expire.

**Options for releasing expired holds**

| Option | For | Against |
|---|---|---|
| Redis key expiry or keyspace events | Timely | Events can be lost; correctness would depend on Redis (it must not) |
| A sweeper only | Simple | Stock stays blocked until the next tick, and nothing runs if no instance has the timer on |
| Lazy release only | No timer | A drop nobody touches keeps stock blocked and the counters stale |
| Lazy release plus a sweeper, both safe to repeat | Prompt where it matters, and a backstop | Two entry points to keep identical (they share one function) |

**Choice: lazy release plus a sweeper, one function, safe to run repeatedly and in parallel.**

- **Entry points:** before every reserve, the due holds of that offer are released; reading a due reservation
  releases it; and each api instance runs a sweep every `SWEEP_INTERVAL_MS` (default 5000; 0 turns the timer off).
- **Exactly once:** each hold is released in its own small transaction. It is picked with
  `FOR UPDATE SKIP LOCKED`, flipped with `UPDATE ... SET status = 'expired' WHERE id = $1 AND status = 'active'`,
  and only then are counters and serials given back. Two workers, or a worker and a request, can never take the
  same hold, and `reserved` never goes below zero (the database would reject it).
- **Clock:** "due" is decided against the injected clock's `now`, passed in as a parameter. Tests move the clock;
  nothing waits in real time.
- **Redis is not involved.** Expiry state is in PostgreSQL only.

**Trade-off accepted.** A due hold that nobody has touched keeps its units out of the counters until the next
sweep, at most one interval later. The catalog, which does not release holds itself, can therefore show a drop as
sold out for up to that long after its last hold expired. The first reserve or read on that offer releases it
immediately. Releasing one hold per transaction means a request that finds hundreds due waits for all of them;
the code marks this as a shortcut and says to bound it per request if a drop ever ends with thousands of holds.

## 4. Webhook handling

**Question.** The browser says "paid"; the payment provider says "paid" a second later, maybe three times, maybe
after "failed". Which of them confirms a purchase, and how do we make duplicates, reordering and forgery harmless?

**Options considered**

| Option | For | Against |
|---|---|---|
| Trust the browser redirect or a client-sent status | Instant feedback | Anyone can send it; invariant 7 forbids it |
| Verify the signature, then process the event synchronously in one transaction | Atomic with stock and order; no extra moving parts | The provider's request waits for the transaction |
| Verify, enqueue, process in a worker | Fast acknowledgement under a burst | A queue to run; a lost or stuck message is a paid order that never appears |
| De-duplicate by event id in Redis | Fast | Redis can be empty or restarted, and correctness must not depend on it |
| De-duplicate by event id in PostgreSQL (`webhook_events.event_id` primary key) | Survives restarts; the same transaction that applies the event stores it | One more write per event |

**Choice: verify the signature first, then apply the event in one transaction, de-duplicated by a primary key.**

- **The only confirmation is a verified webhook.** `POST /webhooks/payment` has no session. The redirect page may
  poll `GET /payments/:id`, which only reads.
- **Signature before anything else.** A guard reads the raw bytes of the request (Nest `rawBody: true`) and checks
  `DropVault-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>` with a constant-time
  comparison. `t` must be within 300 seconds of real time in either direction (`ClockService.systemNow()`, which
  the verify-mode clock offset never shifts). A missing, malformed, tampered, wrongly signed or stale request gets
  `401 INVALID_SIGNATURE` and touches no table. With no secret configured every webhook is refused.
- **Then validation.** Only after the signature: the body must have exactly `eventId`, `paymentId`, `type`
  (`payment.succeeded` or `payment.failed`), `amountCents`, `currency`, `occurredAt`; anything else is `400`.
  An unknown payment is `404`.
- **Each event id is handled once.** The transaction starts with `INSERT INTO webhook_events ... ON CONFLICT
  (event_id) DO NOTHING`. If the row exists, this is a redelivery: `delivery_count` goes up and the answer is
  `200` with nothing else changed. Concurrent copies queue on that row. The same event id for a different payment
  is refused (`409 EVENT_ID_REUSED`) and not counted.
- **Amount and currency must match the payment we stored.** If they do not, the event is recorded with outcome
  `mismatch`, nothing else changes, and the answer is still `200` so the provider stops retrying. The row is the
  evidence for an operator.
- **Locks, in the order of decision 2:** the event row, then the reservation (`FOR UPDATE`), then through the
  inventory module the `offers` row and the `units` rows, then the payment row, then the order and receipt
  inserts. The reservation row lock is what makes the expiry sweeper, checkout and every webhook of one hold take
  turns.
- **Transitions** are a pure function, `nextPaymentState(current, event, holdActive)`:

| Current | `payment.succeeded` | `payment.failed` |
|---|---|---|
| `pending` | hold active: `succeeded`, sell the units, create order and receipt. Hold not active: `refund_required` (decision 5) | `failed` |
| `failed` | same as `pending` (the buyer may pay again while the hold lasts) | ignored |
| `succeeded` | ignored | ignored |
| `refund_required` | ignored | ignored |

  `succeeded` and `refund_required` are final, so a `failed` that arrives after a success, or a second success,
  changes nothing. The payment row is updated only `WHERE status = <the status just read>`, and `orders` has
  `UNIQUE (payment_id)` and `UNIQUE (reservation_id)`, so even a bug above cannot make a second order.
- **Checkout** (`POST /reservations/:id/checkout`, player only) locks the buyer's own active, not-yet-due hold,
  inserts one `pending` payment per reservation (`ON CONFLICT (reservation_id) DO NOTHING`, so asking again returns
  the same payment), commits, and only then calls the provider (5 second timeout). If the provider fails the
  answer is `502 PAYMENT_PROVIDER_UNAVAILABLE`, the payment stays pending, the hold keeps running and a retry reuses
  it. The amount is `quantity x price_cents` in USD, taken from the database, never from the client.
- **Gifts are part of the same transaction.** When the order's recipient is not the buyer, the confirmation
  transaction also inserts the `gifts` row: a claim token of 32 random bytes of which only the sha256 is stored,
  valid for `GIFT_CLAIM_TTL_HOURS` (default 72). So there is never a paid gift without a link or a link without a
  paid gift. The mail with the link is sent only after that transaction has committed and is not awaited, so the
  provider's request does not wait for a mail server. It is sent once and not retried; a failure is logged as
  `gift mail failed for order <id>` with no token, and the gift is still in the recipient's My purchases. A
  redelivered success is ignored (above), so it sends no second mail.
- **Claiming** (`POST /gifts/claim`, a signed-in player) is one conditional `UPDATE ... WHERE token_hash = $h AND
  recipient_id = <session user> AND claimed_at IS NULL AND expires_at > now`. Of any number of parallel claims
  exactly one changes the row. A refusal is explained by a follow-up read: another player's token and an unknown
  token are the same `404 GIFT_NOT_FOUND`; `410 GIFT_ALREADY_CLAIMED`; `410 GIFT_EXPIRED` (a gift is expired from
  exactly `expires_at`).
- **Answers:** `200` for every event that was understood, including ignored and mismatched ones; `401`, `400`,
  `404`, `409` as above. An unexpected error is `500`, and the provider's retry is safe because of the event key.

**Trade-off accepted.** The provider's request is held open for the length of the transaction, which is short but
not zero; a provider with a tight timeout during a burst will retry, and the retries are free. A queue in front of
the handler would absorb bursts better; it is not built. "Failed" is not final in this contract, which assumes the
provider lets one payment be retried; if a real provider issued a new payment per attempt, the `failed` row would
simply stay final.

## 5. Late payment

**Question.** What happens when a success arrives after the hold has expired, and the stock may already have been
given to someone else?

**Options considered**

| Option | For | Against |
|---|---|---|
| Honour it if the units happen to be free | The buyer gets what they paid for | Makes expiry a suggestion; invariant 9 forbids re-taking released stock, and it is racy with the next buyer |
| Extend the hold while a payment is in flight | No late payments | The brief says holds are never extended, and a slow provider would hold stock hostage |
| Honour it by taking any other free unit | Often works | Not what was reserved; for numbered stock it is a different item |
| Record it as `refund_required`: no order, no stock change, visible to the buyer and to staff | Stock stays correct; nothing is invented | Someone has to return the money |
| Refund automatically through the provider | Closes the loop | The mock provider has no refund call, so this would be a claim without behaviour |

**Choice: `refund_required`. The units are never re-taken, and no refund is claimed.**

- **What "late" means.** A success is late when the hold is not active at the moment the event is applied: it
  has expired and been released already, or it is due but nobody released it yet, or it is due exactly now (the
  boundary of decision 3: active at `expires_at - 1 ms`, due at `expires_at`).
- **What happens.** The payment goes to `refund_required`, the event is recorded with outcome `refund_required`,
  no order or receipt is created, and no counter or unit moves. If the hold was due but not yet released, the
  webhook releases it itself under the reservation lock, once, in the same transaction; the sweeper then finds it
  already `expired` and does nothing. A success after an earlier `failed` is late in the same way.
- **Races.** The sweeper and a webhook for the same hold take turns on the reservation row. Exactly one wins: an
  order and a sale, or a release and `refund_required`. Never both (proof test in `payments.int.test.ts`, 50 races).
- **A hold made before the drop ended** and paid after `ends_at` is still honoured, because it keeps its full time
  to live (decision 3). Only holds past `expires_at` are late.
- **What the buyer can see.** `GET /payments/:id` returns `refund_required` and no `orderId` or `receiptId`.
- **What is not done.** This system does not move money. The mock provider has no refund operation, so nothing is
  refunded; `refund_required` is only a durable, queryable mark on the payment and its event. Before production: a
  refund call to the provider with an idempotency key triggered from this state, an alert on every new
  `refund_required`, and a queue for staff to work through them.

**Trade-off accepted.** A buyer who pays at the last second can lose both the purchase and, until staff act, the
money's availability. That is the price of exact expiry: stock is never oversold and a released unit is never taken
back. Keeping the hold long enough for a normal payment is what the 7 minutes are for.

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
  (the demo-drops script does it; the back office does it right after it commits a new drop, and has no edit). Old keys are never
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

## Back-office capability proposed: pause and resume a live drop (not built)

**Why.** A support or fraud issue can appear while a drop is live (a wrong price, a bot wave). Today the only
lever is the end time, which cannot be edited. A pause stops new holds in the next second and costs nothing
if it is never used.

**Design.** `offers.paused_at timestamptz NULL`, set and cleared by `POST /admin/drops/:id/pause` and
`/resume` (admin only, `now` from the injected clock). The reserve statement in the inventory module gains
`AND paused_at IS NULL` in the same conditional `UPDATE` that already checks the window and the free stock
(decision 1), so a pause is atomic with the stock check and is not a second place to forget. The computed drop
state gains `paused`. Existing holds keep their original expiry and can still be paid: a pause never extends or
cancels a hold (holds are never extended, and a late success follows decision 5), and a payment webhook is never refused because of it. Resuming does not
move the end time. The static catalog cache is unaffected because the state is never cached (decision 6).

**Trade-off.** A pause does not recall holds that already exist, so for up to the hold time (7 minutes by
default) units can still be sold. Cancelling holds would need refunds and is a different feature.

## Written KPIs

Not written yet (Task 14).

## Scale write-up

Not written yet (Task 14).

## AI workflow

Not written yet (Task 14).
