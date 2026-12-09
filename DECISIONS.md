# DropVault decisions

Seven decisions from section 4 of the brief, each with the options considered, the choice and the
trade-off accepted, then the one back-office capability I propose, the written KPIs, the scale write-up
and the AI workflow. Every statement that names a mechanism was checked against the code (see "AI workflow").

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
- The counters and the unit rows of one offer change in the same transaction, and only inside the inventory
  module. The seed script's starting history goes through that module too (decision 2).
- **Creating a drop** (back office, admin role only) is one transaction: the offer row with its starting
  `stock`, then `InventoryService.createStock`, which creates serials 1..n as `free` for a numbered offer. The
  client cannot send `reserved` or `sold`; they start at zero. A failure in either step leaves no offer, so
  there is never a numbered offer without its serials. Limits checked on the server: price 1 to 1,000,000
  cents; quantity 1 to 100,000 (pooled) or 1 to 10,000 (numbered); per-player limit 1 to 100; name 3 to 80
  characters after trimming; the end strictly after the opening. A drop that is already over can be created
  (the demo and test data need it); drops cannot be edited or deleted in the back office.

**Trade-off accepted.** For numbered stock the counters and the unit rows describe the same fact twice.
The counters make availability one cheap read and carry the constraint; the unit rows carry identity.
The duplication is kept honest by moving both in one transaction and by tests that assert both sides in the same check. A pooled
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
  Requests for the same recipient and offer queue up; others never wait on each other. The count is every
  `confirmed` and every `active` hold of the recipient, due or not, and a gift counts for the recipient, not the
  buyer. A due hold that is still `active` has to count: the release that runs before each reserve skips a hold
  another transaction has locked, and that transaction can be a success webhook that is about to confirm it. The
  first version counted only holds that were not yet due, which let one player pass the limit by one hold at the
  expiry instant (found by the adversarial review and reproduced by a test that holds the row lock). The accepted
  cost is that while a sweeper is in the middle of releasing one of the recipient's due holds, a reserve for them
  is refused with `LIMIT_EXCEEDED`; retrying a moment later succeeds. The webhook does not take this advisory lock,
  which keeps waiting off the hot path and leaves the lock order below unchanged.
- **Stock writes live in one module** (`apps/api/src/inventory`). Reservation code decides, inventory code writes.
  Nothing else changes the counters or a unit's status, the seed script included: it inserts the offers with
  `sold = 0`, creates the serials with `createStock`, then replays each of its 477 historical purchases through
  `holdPooled` or `holdSerials` and `sell`, using that purchase's own hold and confirmation times as the clock.
  The history therefore contains only states a request could produce, and the database checks still back it up.
  A test (`inventory-boundary.test.ts`) scans `apps/api/src` and fails when a file outside `inventory` writes
  `sold`, `reserved` or the units table; it is a text-pattern scan, so it would not see SQL built by joining
  strings. The accepted cost is one hold and one sell call per historical purchase instead of a few bulk
  statements; the seed test, which seeds the full catalog, still finishes in about a second. (An earlier version
  of the seed loaded the `sold` counters directly; the owner asked for this change.)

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
  once when the hold is made. Nothing extends or renews it, including a payment in progress. The one way to make
  a hold live longer is test mode: with `VERIFY_MODE` on, an admin can move the api's whole clock, and a hold made
  while it is moved forward lasts longer in real time once it is put back. The proof test that moves it puts it
  back when it finishes. The mode is off by default in the code and is switched on in the compose file for the whole
  dev stack so the verify skill can run the proofs against it; a production deployment leaves it off.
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
| Lazy release plus a sweeper, both safe to repeat | Prompt where it matters, and a backstop | The sweeper function is shared by the lazy path and the timer, but the webhook (decision 5) has its own copy of the same two statements for a hold it has already locked, so the two have to be kept alike |

**Choice: lazy release plus a sweeper, one shared function, safe to run repeatedly and in parallel.**

- **Entry points:** before every reserve, the due holds of that offer are released; reading a due reservation
  releases it; and each api instance runs a sweep every `SWEEP_INTERVAL_MS` (default 5000; 0 turns the timer off).
  A success webhook that finds its hold due releases it itself, under the lock it already holds (decision 5).
- **One bad hold does not stop the rest:** if releasing one hold fails (its offer's counters have drifted, so the
  check constraint refuses the write), that hold's transaction rolls back and it stays `active`; the sweep logs it,
  skips it for the rest of that pass and carries on with every other hold on every offer. Before this, the same
  hold would have been picked first on every pass and nothing else would ever have been released.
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
  `401 INVALID_SIGNATURE` and touches no table. With no secret configured every webhook is refused. (A POST
  that is not `application/json` is refused one step earlier with `415` by the global JSON-only guard; the
  provider mock always sends JSON, and no table is touched either way.)
- **Then validation.** Only after the signature: the body must have exactly `eventId`, `paymentId`, `type`
  (`payment.succeeded` or `payment.failed`), `amountCents`, `currency`, `occurredAt`; anything else is `400`.
  An unknown payment is `404`.
- **Each event id is handled once.** The transaction starts with `INSERT INTO webhook_events ... ON CONFLICT
  (event_id) DO NOTHING`. If the row exists, this is a redelivery: `delivery_count` goes up and the answer is
  `200` with nothing else changed. Concurrent copies queue on that row. The same event id for a different payment,
  or for the same payment with a different type, is not a redelivery: it is refused (`409 EVENT_ID_REUSED`) and not
  counted, so a `succeeded` can never be swallowed because it reused the id of an earlier `failed`.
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
  changes nothing. The payment row is updated only `WHERE status = <the status just read> AND status IN
  ('pending', 'failed')`, so a state machine that ever allowed leaving a final state would roll the transaction back
  (a 500 the provider retries) instead of undoing a settled payment; a mutation check showed the difference, two
  orders left with a `failed` payment without the clause and none with it. A trigger that refuses the change in the
  database itself is not built: it would be a new migration, and "an order implies a succeeded payment" is therefore
  enforced by the code and this clause, not by a constraint. `orders` has
  `UNIQUE (payment_id)` and `UNIQUE (reservation_id)`, so even a bug above cannot make a second order.
- **Checkout** (`POST /reservations/:id/checkout`, player only) locks the hold's row, requires it to be the
  buyer's own, active and not yet due (anyone else gets 404), inserts one `pending` payment per reservation (`ON CONFLICT (reservation_id) DO NOTHING`, so asking again returns
  the same payment), commits, and only then calls the provider (5 second timeout). If the provider fails the
  answer is `502 PAYMENT_PROVIDER_UNAVAILABLE`, the payment stays pending, the hold keeps running and a retry reuses
  it. The amount is `quantity x price_cents` in USD, taken from the database, never from the client.
- **Gifts are part of the same transaction.** When the order's recipient is not the buyer, the confirmation
  transaction also inserts the `gifts` row: a claim token of 32 random bytes of which only the sha256 is stored,
  valid for `GIFT_CLAIM_TTL_HOURS` (default 72). So there is never a paid gift without a link or a link without a
  paid gift. The mail with the link is sent only after that transaction has committed and is not awaited, so the
  provider's request does not wait for a mail server. It is sent once and not retried; a failure is logged as
  `gift mail failed for order <id> (<error name>)` with no token, and the gift is still in the recipient's My purchases. A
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

- **What "late" means.** A success is late when the hold is not active at the moment the api received the event
  (the time is read when the handler starts, before it waits for a database connection or for locks): it has
  expired and been released already, or it is due but nobody released it yet, or it is due exactly now (the
  boundary of decision 3: active at `expires_at - 1 ms`, due at `expires_at`). A success received just before
  expiry that is still waiting for locks when the hold falls due is therefore honoured and becomes an order; the
  limit count (decision 2) keeps counting that hold until then, so honouring it cannot let the player pass the limit.
- **What happens.** The payment goes to `refund_required`, the event is recorded with outcome `refund_required`,
  no order or receipt is created, and no counter or unit moves. If the hold was due but not yet released, the
  webhook releases it itself under the reservation lock, once, in the same transaction; the sweeper then finds it
  already `expired` and does nothing. A success after an earlier `failed` is late in the same way.
- **Races.** The sweeper and a webhook for the same hold take turns on the reservation row. Exactly one wins: an
  order and a sale, or a release and `refund_required`. Never both. Three tests in `payments.int.test.ts` show it:
  one fixes each order of arrival (sweeper first gives `refund_required`, webhook first gives an order), one runs
  50 real races and checks that each ends in exactly one consistent outcome, and one mixes reserves, checkouts,
  webhooks and sweepers on a single offer and checks every counter against its rows. The 50-race test does not
  assert how the 50 split between the two outcomes, because that depends on the machine.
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
  version bump is stale for at most 60 s. Because the key is made from the request's filters, a client can make
  endless distinct keys; Redis is started with `--maxmemory 128mb --maxmemory-policy allkeys-lru`, so the cache
  stays bounded and drops its least recently used entries (it holds nothing that is not rebuilt from PostgreSQL),
  and the numeric filters have an upper bound.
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

**Why.** A support or fraud issue can appear while a drop is live (a wrong price, a bot wave). Today there is no
lever at all: the end time cannot be edited and a drop can be neither paused nor deleted. A pause stops new holds in the next second and costs nothing
if it is never used.

**Design.** `offers.paused_at timestamptz NULL`, set and cleared by `POST /admin/drops/:id/pause` and
`/resume` (admin only, `now` from the injected clock). The reserve statement in the inventory module gains
`AND paused_at IS NULL` in the same conditional `UPDATE` that already checks the window and the free stock
(decision 2), so a pause is atomic with the stock check and is not a second place to forget. The computed drop
state gains `paused`. Existing holds keep their original expiry and can still be paid: a pause never extends or
cancels a hold (holds are never extended, and a late success follows decision 5), and a payment webhook is never refused because of it. Resuming does not
move the end time. The static catalog cache is unaffected because the state is never cached (decision 6).

**Trade-off.** A pause does not recall holds that already exist, so for up to the hold time (7 minutes by
default) units can still be sold. Cancelling holds would need refunds and is a different feature.

## Written KPIs

| KPI | Target | Where it is answered |
|---|---|---|
| No oversell (pooled), no double serial, purchase limit | `sold + reserved <= stock`; each serial sold once; the limit never exceeded | Proof tests 1 and 2 (`proof/test/1-pooled-no-oversell.proof.test.ts`, `proof/test/2-serial-and-limit.proof.test.ts`), backed by the database constraints in decisions 1 and 2 |
| Webhook correctness | Exactly one outcome per payment | Proof test 3 (`proof/test/3-webhook-idempotency.proof.test.ts`), decision 4 |
| Reservation expiry | Units back in stock after the hold time, the same result every run | Proof test 4 (`proof/test/4-expiry-controlled-clock.proof.test.ts`, injected clock, no waiting), decision 3 |
| Time to first run | Clean machine to a running system in under 10 minutes | README, "Run" (the command); the timed clean-clone run is recorded in `docs/README-full.md`, "Run" |
| Caching, latency, security, own KPI | Written | The sections below |
| Scale | What breaks first at drop opening | "Scale write-up" |

The proof tests ran three times in a row on the final code and all four passed each time; the 500-attempt test
took 1,554, 1,034 and 3,748 ms.

### Caching

Decision 6 has the options. In short: **cached** (Redis) are the static fields of the offers that match one
combination of filters (id, name, game, category, price, stock type, opening and end time), under the key
`catalog:v{version}:{sha1(normalized filters)}` with a 60 second TTL. **Invalidation** is a version counter that
is bumped when a drop is created (and by the demo-drops script); old keys are simply never read again. **Never
cached:** stock, reserved, sold, available, the per-player limit, the drop state, the state of any serial, and
anything about a user. They are read from PostgreSQL on every request, and the drop state is computed from the
injected clock each time. Redis down or slow costs speed only: each cache call has a 200 ms limit and the request
falls back to PostgreSQL.

### Latency

Targets, set by me. They are targets; no load test of the catalog was run, so the catalog numbers are not measured.

| Path | Target | What threatens it |
|---|---|---|
| Catalog list | p95 at most 250 ms with a warm cache, at most 600 ms on a miss | The live counters are one PostgreSQL read on every request, even on a cache hit; the pool is 20 connections per api instance; a slow Redis adds up to 200 ms before the fallback; the first request for each filter combination after a version bump or after 60 s runs the full filter query |
| Reserve | p95 at most 500 ms and p99 at most 1 s for up to 100 simultaneous attempts on one drop | Every hold on one drop passes through its `offers` row (decision 2), so simultaneous attempts queue; each queued request holds one pooled connection (a request that cannot get one in 10 s fails); due holds of the offer are released before each reserve, one transaction each (decision 3); requests for the same recipient and offer wait on one advisory lock |

What was measured: proof 1 pushed 500 simultaneous reserve-and-pay attempts through one drop in 1.0 to 3.7 s
(three runs, one api instance, Docker on a laptop), which is roughly 130 to 480 attempts a second including the 50
winners' payments. The proof does not record per-request latency, so there are no percentiles. It does show that at
500 simultaneous attempts the slowest ones waited as long as the whole burst, so the reserve target above is
**not** met at that size on this machine; beyond about 100 simultaneous attempts per drop, queueing is expected and
the waiting room in the scale write-up is the answer, not a faster query.

### Security baseline

Built:

- **Webhook signature**, checked on the server before validation and before any database access (decision 4):
  HMAC-SHA256 over `<timestamp>.<raw body>`, constant-time comparison, 300 second tolerance. An unsigned or
  tampered webhook gets 401 and changes nothing. With no secret configured, every webhook is refused.
- **Back-office authorization on the server:** every `/admin` route needs the `admin` role; anonymous callers get
  401 and players get 403. The pages hide the links, but the server decides. A test walks every `/admin` route.
- **Receipt IDs:** 16 random bytes, base64url (22 characters). The QR encodes only that ID. A receipt is returned
  to its owner only; another player gets 404.
- **Gift claim token:** 32 random bytes, only the sha256 stored, valid 72 hours by default, usable once, and by
  the recipient only. Used and expired tokens answer 410; an unknown token, and someone else's, answer 404.
  The api never logs it. The web server would have, because the mailed link is a page address that the browser
  requests from it: so nginx serves `/claim/` from its own location with no access log line, and every response
  carries `Referrer-Policy: no-referrer`, so the page's own requests do not repeat the address in a referer header
  either. Checked by requesting a made-up token and reading the container log.
- **Sessions and passwords:** an opaque 32 byte token whose sha256 is stored, an `HttpOnly`, `SameSite=Lax`
  cookie, 12 hour lifetime; passwords hashed with scrypt and a random salt and compared in constant time; the
  login password length is capped. State-changing requests must be `application/json` (a CSRF defence next to
  `SameSite`). An unknown name and an account that has no usable password (the bulk players of verify mode carry a
  marker, not a hash) both check the password against a dummy hash, so every login attempt costs one scrypt and
  the time taken does not say which names exist; such an account is refused whatever is sent, and a test covers it.
  The browser forgets everything cached for the previous user when someone signs in, signs out or gets a 401.
- **Input:** request bodies are validated against explicit types, unknown fields are rejected, and request
  values reach SQL only as bound, explicitly cast parameters (a search for interpolation in query text finds only
  fixed fragments). Because of the cast, a number the column cannot hold becomes a database error, so serials,
  price filters and the serial window are checked against the range of a 32-bit column before they get that far.
  A date must be the extended form `YYYY-MM-DDTHH:mm[:ss[.fff]]` with a zone and a year from 1000: a strict
  ISO 8601 check alone also accepts ordinal and week dates and year 0000, which the date parser or the column then
  refuses. Both kinds of input used to come back as a 500 (found by the second adversarial review) and now give 400.
- **No secrets in the repository:** the database password and the webhook secret are generated at the first start
  into a Docker volume. The only credentials in the repository are the seeded demo logins listed in the README.

Not built; what I would add before production:

- **Rate limiting** per address and per account (the api has none), with a stricter limit and a slowdown on
  failed logins, and multi-factor sign-in for admin accounts. It matters most on login: every attempt costs about
  30 ms of one of Node's four worker threads, so a few hundred attempts a second would keep the pool busy and slow
  every other login (and hostname lookups). It needs a cap on concurrent hashes as well, and `trust proxy` for the
  nginx hop, because the api sees only nginx's address today.
- **Bot protection at the opening:** a waiting room and edge rules (see the scale write-up), plus a challenge on
  the reserve call, because 300,000 simultaneous players include scripts.
- **TLS everywhere with `Secure` cookies** (`COOKIE_SECURE` exists and is off for local http), HSTS, and a
  content-security policy. Built already: nginx sends `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`
  and `Referrer-Policy: no-referrer` and hides its version; the api no longer sends `X-Powered-By`. The policy is
  not built because the component library writes inline styles, so it needs nonces first.
- **Housekeeping and hardening of what the stack ships:** expired rows in `sessions` are never deleted (correctness
  holds, since every lookup checks `expires_at`, but the table grows: delete past-expiry rows in the sweeper);
  `VERIFY_MODE` and the payment mock are on in the compose file by the owner's choice so the proofs run with two
  commands, which a deployment must not copy (test hooks, an unauthenticated mock that signs webhooks, a return
  address that can be any URL); the api image carries the root dev dependencies and should be built from production
  dependencies only; Redis has no password, which is fine bound to 127.0.0.1 and not on a shared host.
- **Deeper input validation:** a maximum length and a character policy on every string, a request size limit, and
  a review of the search text handling.
- **A real provider's signature scheme,** its replay window and an allow-list of its addresses, with the webhook
  secret in a managed secret store and rotated.
- **An audit trail** of back-office actions, and a refund process for `refund_required` payments (decision 5).
- **Gift consent and abuse limits.** A gift counts toward the recipient's limit (CLAUDE.md invariant 4, and the
  brief), so another player can use up someone's limit on a drop by holding or paying for units addressed to them.
  The recipient field also answers `404 RECIPIENT_NOT_FOUND` or `201`, which shows whether a username exists. Both
  follow from the brief's design; a way for the recipient to refuse a gift, and rate limiting on that field, would
  come before production.
- **A database rule that an order needs a succeeded payment** (a trigger in a new migration); today the state
  machine and the final-state clause in decision 4 enforce it, and the own KPI below checks it.

### Own KPI: no stuck holds

**Target:** no `active` reservation more than two sweep intervals past its `expires_at` (10 seconds with the
default `SWEEP_INTERVAL_MS` of 5000), `reserved` on every offer equal to the sum of its active holds, and no order
whose payment is not `succeeded`. On a live
drop a dead hold is stock nobody can buy and nobody sees, and the drop is short, so this is the failure that costs
money quietly. The check is a query, run by hand or by an alarm, not application code (so it may use the database
clock):

```sql
SELECT count(*) FROM reservations WHERE status = 'active' AND expires_at < now() - interval '10 seconds';
SELECT count(*) FROM offers o WHERE o.reserved <> COALESCE(
  (SELECT sum(r.quantity) FROM reservations r WHERE r.offer_id = o.id AND r.status = 'active'), 0);
SELECT count(*) FROM orders o JOIN payments p ON p.id = o.payment_id WHERE p.status <> 'succeeded';
```

Run against the development database after three proof runs and the test suite (1,487 confirmed and 133 expired
reservations): 0, 0 and 0, and 0 offers with `sold + reserved > stock`. Three holds were active at that moment,
all inside their 7 minutes (proof 4 leaves one hold to show the units were re-sold), so this shows nothing was
left behind; it is not a load result. The third query is there because the adversarial review found one order whose
payment was `failed`, left behind in this database by an earlier deliberate check of a guard; the row was repaired
and the query now returns 0. Before production this becomes a metric with an alarm when it stays above zero for
two minutes.

## Scale write-up

**The load.** 300,000 players in 10 seconds is about 30,000 requests a second on the store pages, and every
player who gets in tries to reserve one of 10,000 units, so at least 290,000 attempts are doomed.

**What breaks first: the hot offer row, then the connection pool.** Every attempt on a drop, including the ones
refused because the stock is gone, has to wait for the row lock on that drop's `offers` row (decision 2). The
proof run above pushed 500 attempts through one drop at roughly 130 to 480 a second; at that rate 300,000
attempts would queue for about 10 to 37 minutes, and each queued request holds one of the 20 pooled connections
(failing after 10 seconds), so the api would start returning errors long before the stock was gone. That is an
extrapolation from a laptop, not a load test. Next would be the catalog: the counter read on every list request
(decision 6) would put thousands of queries a second on the one primary.

**What I would change, in this order.**

1. Take the crowd off the database: the page shell and the static catalog fields on **CloudFront**, with **WAF**
   rate and bot rules at the edge.
2. Admit only what the database can take: a per-drop **waiting room** (a token bucket at the edge, or **SQS**) lets
   a few thousand attempts through at a time and answers the rest with a position or a plain sold-out. In front
   of reserve, a Redis counter on **ElastiCache** can refuse early once it reaches zero, as a gate only:
   PostgreSQL still decides, and its constraints hold when Redis is empty or stale.
3. Spread the hot row: split the stock of a pooled drop into N sub-rows (for example 16) so holds lock different
   rows. The cost is a harder all-or-nothing for a multi-unit hold and a scan for the last units. Numbered stock
   already has one row per serial.
4. Stop connection exhaustion: **Aurora PostgreSQL** with **RDS Proxy** in front, a reader for the live counters,
   and the api on **ECS Fargate** behind an **ALB**, scaled on a schedule before the opening and on request count
   after it.
5. **CloudWatch** alarms on lock wait, pool wait, 5xx and the stuck-holds query.

Not done: none of this is built or load tested; decisions 2 and 6 name where the current design stops.

## AI workflow

**How Claude was set up.**

- `CLAUDE.md` in the repository root, written before any code: the scope and its three levels, the stack the
  owner chose, the 12 invariants (stock, serials, one module that writes stock, the per-player limit, the injected
  clock, all-or-nothing holds, webhook-only confirmation, idempotent and ordered webhooks, late payment, one
  transaction, one lock order, safe repeated expiry), and the rules for testing, git and reporting. One of them
  drives the case below: *a test that guards a lock or a condition must be seen to fail without it*.
- A written plan, `docs/plans/2026-12-09-dropvault-build.md`: 16 tasks (task 15 fixes what the adversarial
  review found, below, and task 16 the seed shortcut that verification surfaced), each with files, decisions and a definition of done. The plan file is the source of truth: it is re-read after every context reset and ticked
  after every task. The open design questions were put to the owner first (listed in `AI_LOG.md`), and the owner
  approved the plan before any code.
- One commit per task, never squashed. The repository's own verify skill
  (`.claude/skills/verify-dropvault/SKILL.md`) runs the four proof tests against the running stack.
- Browser checks drive real Chrome and compare every result with an independent source (the API, the mail catcher,
  a QR decoder), because typecheck and unit tests do not show layout or wiring faults.
- `AI_LOG.md` holds the owner's prompts word for word.

**Human review and automated review, kept apart.**

- *Human:* the owner answered the questions recorded in `AI_LOG.md` (how to build, the architecture, which email
  goes in the commits, how to split the work, the UI library, how a gift link is delivered and who may open it,
  what "sold out" means, how long a hold made before the end lives, whether verify mode is on by default),
  approved the first plan and then the 14-task plan, and sent one further message ("countinue"). At the
  verification gates the owner then chose an adversarial review ("Start adversial review"), sent "fix the
  findings", chose "Fix the seed deviation" and approved; afterwards the owner asked for the build to be tested
  against the brief ("Test against requirements") and sent "Fix the findings" for the two it reported. These are
  directions to Claude, all word for word in `AI_LOG.md`. No
  line-by-line human code review is recorded in this repository so far.
- *Automated:* after each backend task, every guard (a lock, a condition, a boundary, a signature check) was
  removed on purpose, a named test had to fail, and the code was restored byte for byte (the plan notes list them
  per task). The browser runs for the web tasks. Before the final report, a second Claude instance with read-only
  access re-read this file's decisions against the code (about 110 mechanism claims). It found no contradiction in a
  mechanism, number, constraint or lock order, one wrong cross-reference (decision 1 where decision 2 was meant)
  and several claims stated too strongly; I confirmed the three that bore on behaviour (the seed script writing
  counters directly, the JSON-only guard running before the signature guard, and the exact log line for a failed
  gift mail) in the source and corrected all of them in this file.

**One case where Claude was wrong, and how it was caught (Task 7, commit `baad36f`).** The race between a
payment webhook and the expiry sweeper has two outcomes for one reservation: the order wins, or the expiry wins
and the late payment becomes `refund_required`. Claude wrote a 50-race test for it and it passed. Under the rule
above, Claude then removed the `sell` step (the code that marks the serials sold when the order wins) to see
the test fail. It stayed green. The reason: the test started the in-process sweeper at the same moment as the
webhook, but a webhook needs an HTTP round trip first, so the sweeper always won, and the "order wins" branch never
ran. The test could not have caught a bug in half of the behaviour it claimed to guard. It was caught by the
removal check, not by reading the test. The fix starts the sweeper 0 to 9 milliseconds after the webhook so that
both outcomes happen (41 orders and 9 refunds in the measured run), and the test now fails when the reservation
lock is removed. That split depends on the machine, as the later adversarial review pointed out, so each order of
arrival now also has its own deterministic test (decision 5). The same run found a second weak test: the check "no transaction is open while the payment
provider is called" looked only at the last call, so a version that also called the provider inside a transaction
passed; it now checks every call. The first version of the test was never committed; the record is the Task 7
note in the plan. Other recorded corrections are in the Task 12 notes (a hold panel that could lose an expired hold,
and a README sentence about failed payments that the state machine contradicted, found by reading
`payment-state.ts`).
