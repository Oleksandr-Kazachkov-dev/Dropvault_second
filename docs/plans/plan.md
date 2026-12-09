# DropVault (AC11) — implementation plan

Approved by the owner (AI_LOG.md, section 4); input for the build session, not a /spec plan file.
Source of requirements: the AC11 brief only.
Stack (owner's choice): React + TS (Vite), NestJS + TS, PostgreSQL, Redis. All code written fresh.

## Ports and setup
- Compose project `dropvault-ac11`. Host ports: web 8180, api 4200, payment mock 4300,
  Postgres 55433, Redis 56379 (all bound to 127.0.0.1). Not used: 3000, 3001, 3002, 8000 and the
  ports of the earlier project.
- Setup in two commands: `docker compose up --build` (migrates and seeds on first start), then
  open the web port. Tests: `npm test` (unit) and `npm run proof` (the four proof tests against
  the running stack). Verify skill wraps `npm run proof`.

## The seven decisions (what I will write in DECISIONS.md)
1. **Inventory:** a mix. `offers` keeps counters `stock / reserved / sold` for both stock types,
   with `CHECK (sold + reserved <= stock AND reserved >= 0 AND sold >= 0)`. Numbered stock also
   has a `units` row per serial (`free | reserved | sold`, `reservation_id`). Both change in the
   same transaction, only in `InventoryService`. Alternative rejected: counter only (cannot pick
   a serial), ledger only (slow availability reads under load).
2. **Concurrency:** atomic conditional UPDATEs, no read-then-write. Pooled: `UPDATE offers SET
   reserved = reserved + n WHERE id = $ AND stock - sold - reserved >= n AND now in window`.
   Serial: `UPDATE units SET status='reserved' ... WHERE serial = ANY($) AND status='free'` and
   check the row count; "any available" uses `FOR UPDATE SKIP LOCKED`. Per-player limit: a
   transaction-level advisory lock per (recipient, offer), then count held + sold units for that
   recipient and compare to the offer's limit. Lock order everywhere: advisory lock →
   reservations → offers → units → payments/orders. Rejected: Redis script (second source of
   truth), SERIALIZABLE retries (retry storms at drop opening).
3. **Reservation state and expiry:** state lives in PostgreSQL (`reservations.expires_at`).
   Expiry fires from a sweeper (interval, batch `FOR UPDATE SKIP LOCKED`) and lazily before a
   reserve on the same offer. Both release a hold exactly once (conditional status change).
   Rejected: Redis TTL keys (a lost key would strand stock), delayed queue (extra moving part).
4. **Webhooks:** HMAC-SHA256 over `timestamp.rawBody`, header `t=…,v1=…`, 5-minute tolerance,
   verified before any write. Idempotency key = provider event id (`webhook_events` primary
   key). Payment states: `pending → succeeded | failed`, `succeeded` is terminal; a `failed`
   after `succeeded` is stored and ignored; a `succeeded` after `failed` is accepted only while
   the hold is still active. One payment, one order (unique constraint).
5. **Late payment:** a success after expiry never re-takes stock. The payment becomes
   `refund_required`, the player is told, the back office sees it. The mock provider has no
   refund API, so nothing claims money moved.
6. **Caching:** Redis caches only static offer data (name, game, category, price, opening and
   end time) for the catalog list, keyed by the normalized filter query, invalidated when the
   back office creates or changes a drop, with a short TTL as a backstop. Never cached: stock
   numbers, drop state, reservations, limits, sessions, receipts. If Redis is down the catalog
   reads from PostgreSQL.
7. **Data stores:** PostgreSQL is the source of truth (READ COMMITTED plus constraints and
   locks; no reliance on isolation upgrades). Redis is cache only.

Written KPIs: caching, latency (targets for catalog and reserve, and what threatens them),
scale (half page, 300,000 players in 10 s, 10,000 units, AWS services), security, and my own KPI
"no stuck holds": no expired-but-unreleased reservation older than two sweeper intervals.

## Data model (tables)
players, games, offers (+ counters, `stock_type`, `per_player_limit`, `opens_at`, `ends_at`),
units, reservations, payments, webhook_events, orders, receipts (unguessable id), gifts (claim
token stored as a hash, expiry, used_at), sessions.

## Tasks (one commit each, test first, browser check for UI)
1. docs: CLAUDE.md and AI_LOG.md (first commit); .gitignore.
2. chore: scaffold npm workspaces, TypeScript, Vitest, ESLint, compose (db, redis, api, mock, web).
3. feat(api): schema, migrations, constraints, seed (3 games, ~150 offers, players, admin).
4. feat(api): clock module, auth, roles.
5. feat(api): catalog and filters, drop state, Redis static cache.
6. feat(api): inventory and reservations (pooled, numbered, limits, TTL, expiry). Proof tests 1, 2, 4.
7. feat(payment-mock): pay page (succeed / fail / slow), signed webhooks that repeat, delay, reorder.
8. feat(api): checkout, webhook handling, payment state machine, orders, late payment, receipts. Proof test 3.
9. feat(api): gifts, claim links, My purchases, QR payload.
10. feat(api): back office (create drop, live stock, orders with webhook history).
11. feat(web): theme and component layer, shell, login, catalog, date-time range filter.
12. feat(web): reserve flow, serial picker, countdown, checkout, My purchases, receipt QR, gifts.
13. feat(web): back office pages.
14. feat: verify skill and `npm run proof` (black-box against the running stack, test-only hooks
    behind `VERIFY_MODE` and admin role for bulk players and clock advance).
15. docs: README, DECISIONS.md, scale write-up, AI workflow section; final verification.

## Verification
Unit and integration tests against real PostgreSQL; the four proof tests, repeated three times;
a negative check for each lock guard (remove it in a scratch copy, see the test fail);
browser run of every flow; clean-clone start by the README. Frontend gets no unit-test runner
unless time allows.

## If time runs out (cut from the bottom, say so in README)
Live stock polling polish, stock meter, manual refund, waiting room, back-office extras.
Never cut: the four proof tests, security baseline, the seven written decisions.

## Risks
- Test-only hooks (bulk players, clock advance) are a security surface; gated by `VERIFY_MODE`
  and admin role, off unless compose sets it, written up in DECISIONS.md.
- 500 parallel requests need enough database connections: pool and `max_connections` are
  sized for it and the numbers go in DECISIONS.md.
- The AI workflow section must describe a real Claude mistake; it is written only once one has
  actually happened and been caught.
