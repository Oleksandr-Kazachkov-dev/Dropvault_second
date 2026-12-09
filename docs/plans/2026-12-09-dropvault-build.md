# DropVault Build Implementation Plan

Created: 2026-12-09
Author: sashacazachcov91@gmail.com
Agent: Claude Code
Status: VERIFIED
Approved: Yes
Iterations: 2
Worktree: No
Type: Feature

## Summary

**Goal:** From an empty repo, ship DropVault as the AC11 brief describes. It is a limited-drop store with pooled and numbered stock and short reservations. A purchase is confirmed only by a signed webhook from the payment mock. Players can send gifts with a one-time claim link. A role-protected back office manages drops. The project also includes the four proof tests, a verify skill, `README.md` and `DECISIONS.md`. A clean machine reaches a running system with `docker compose up -d --build`.

## Out of Scope

- Everything in brief section 5 (optional): player live-stock push or polling beyond refetch-after-mutation, stock meter, manual refund, waiting room, back-office extras (pause, add stock, charts, CSV, fraud flags), player extras. The "own back-office capability" is **described** in `DECISIONS.md` (pause or resume a live drop), not built.
- Brief section 7: real payment provider, real email, cloud deployment, mobile, multi-currency (USD only), multi-language.
- Editing a drop after creation. The back office creates drops, and the per-player limit is set at creation.
- Retrying payment on the same reservation after a `failed` event. The hold stays until it expires (decision 4).
- Rate limiting, bot protection and deeper input validation are **written** in `DECISIONS.md` as pre-production work, not built.

## Approach

**Chosen:** the owner-approved design in `docs/plans/plan.md`:
- **Backend:** a NestJS modular monolith on PostgreSQL through `pg` with raw parameterized SQL. Stock guards are atomic conditional `UPDATE`s plus `CHECK` constraints, and the per-recipient limit uses a transaction-level advisory lock.
- **Redis:** caches static catalog rows only.
- **Payment mock:** a separate `node:http` service.
- **Web:** React + MUI with its own theme and component layer, served by nginx.
- **Runtime:** everything runs in docker compose, including the test runners.

**Why:**
- **Gives:** every oversell and double-sell guard is a single SQL statement backed by a DB constraint, so correctness does not depend on Redis, the frontend or one API instance.
- **Costs:** all reservers on one pooled drop serialize on that offer's row. That is fine at 500 requests, and it is named as the first scale bottleneck in the scale write-up.

## Context for Implementer

- **Read first:** the project `CLAUDE.md`. Its 12 invariants are the acceptance bar for every task.
- **Cross-task rules:**
  - **Inventory module:** `apps/api/src/inventory/inventory.service.ts` is the only code that writes stock counters or unit status.
  - **Clock:** business time comes only from `ClockService.now()`. It is passed into SQL as a parameter, with no SQL `now()`.
  - **Read `now` once per request, before opening the transaction**, and pass it in. In VERIFY_MODE, `now()` reads a DB row. Calling it inside an open transaction would need a second pool connection per request, and 20 open transactions waiting for a 21st connection is pool starvation.
  - **Network calls:** no provider or mail network call runs inside a DB transaction.
- **Lock order**, the same everywhere and written in decision 2:
  1. `webhook_events` insert
  2. advisory lock (recipient, offer)
  3. `reservations`
  4. `offers`
  5. `units`
  6. `payments`
  7. `orders` / `receipts` / `gifts`
- **Commits:** each task ends with exactly one commit. Before it, check `git config user.email` is `sashacazachcov91@gmail.com` and append the owner's new prompts word for word to `AI_LOG.md`. Never push.
- **DECISIONS.md:** a task that makes a statement in it true or false updates it in the same commit.

## Runtime Environment

- **Start:** `docker compose up -d --build`. The api container migrates and seeds on start.
- **Ports:** all bound to 127.0.0.1. Never use 3000, 3001, 3002 or 8000.

  | Service | Port |
  |---|---|
  | web | 8180 |
  | api | 4200 |
  | payment mock | 4300 |
  | Postgres | 55433 |
  | Redis | 56379 |
  | Mailpit UI | 58025 |

- **Health:**
  - `curl -fsS http://127.0.0.1:4200/health`
  - `curl -fsS http://127.0.0.1:4300/health`
  - `curl -fsS http://127.0.0.1:8180/`
- **Tests:**
  - API suite against a separate `dropvault_test` database: `docker compose run --rm --build test`
  - Four proof tests against the running stack: `docker compose run --rm --build proof`
- **Restart one service:** `docker compose up -d --build api` (or `web`, `payment-mock`).

## Assumptions

- **Player ID for gifts:** the recipient "player ID" is the player's username (seeded `player1`…`player6`). Every page shows it as "Your player ID". Tasks 8 and 12 depend on this.
- **Demo drops:** "≥2 drops opening during the demo" means two demo drops seeded relative to seed time (+5 min, +20 min). `demo-drops` re-times them to now on demand. Task 2 depends on this.
- **Proof-test drops:** proof tests create their own drops under seeded game 1, named `[proof] …`, ending 15 min after creation. They are visible in the catalog, and the README notes it. Task 10 depends on this.

## Risks and Mitigations

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| 500 parallel requests exhaust Postgres connections | Medium | Proof test 1 flakes | API `pg` pool `max: 20`, Postgres default `max_connections` 100, pool sizing written in decision 7. Proof suite run 3× green (Task 10). |
| Deadlock from inconsistent lock order | Medium | 500s under load | One lock order (Context above). The sweeper expires one reservation per transaction. Integration tests run reserve, expiry and webhook concurrently (Tasks 5, 7). |
| The global test-clock offset disturbs the demo | Medium | Countdowns jump | Offset only in VERIFY_MODE and admin-only. Proof test 4 resets it to 0 in `afterAll`. |
| Host swap was 97% used and the Docker VM has 4 GB at planning time | High | Slow or flaky 500-request proof, OOM-killed containers | Before every heavy step (full stack up, proof runs) check `memory_pressure`, swap and `docker stats --no-stream`. Run test batches sequentially, one workspace at a time, with a worker cap of 2. Stop only stacks started in this session (`docker compose down` for the `dropvault-ac11` project). Report free % and swap before and after. A timeout is rerun alone before it counts as a failure. |
| No real "Claude was wrong" case occurs during the build, but the brief requires one in `DECISIONS.md` | Medium | Mandatory deliverable missing or invented | Task 14 searches the real record for a genuine correction: commit messages, `AI_LOG.md`, reverted approaches, a failed first draft of a lock order or SQL guard, a proof test that failed during Task 10's negative check, spec-review findings that changed the plan (for example the Task 7 amount-mismatch and hold-past-end gaps). It cites the one it finds. If none is found, `DECISIONS.md` says so plainly. Nothing is invented. |
| MUI X Pro components used by accident | Low | Licence warning or watermark | Only `@mui/x-date-pickers` (MIT). ESLint `no-restricted-imports` bans `@mui/x-date-pickers-pro` (Task 11). |
| Docs drift from code | Medium | Contradicted in live session | Each decision is written in the task that implements it. Task 14 re-checks every `DECISIONS.md` claim against the code. |

## E2E Test Scenarios

The stack is started with `docker compose up -d --build`, and the browser goes to `http://127.0.0.1:8180`. Logins (README): `player1`…`player6` and `admin`, with the passwords listed in the README.

### TS-001: Catalog filters with the date-time range control
**Priority:** Critical
**Preconditions:** Logged in as player1.
**Mapped Tasks:** Task 4, Task 11

| Step | Action | Expected Result |
|------|--------|-----------------|
| 1 | Open `/` | Offer cards appear with game, category, price, state badge and remaining stock. Upcoming cards show a countdown. |
| 2 | Type part of an offer name in search | The list narrows to matching names. The URL query has `q=`. |
| 3 | Select two games in the game multi-select and category "Skin" | Only skins from those two games are shown. |
| 4 | Open the opening-time control. Pick a start day and end day in one calendar, then pick the from-time and to-time in the same popover. Apply. | The field shows `<date time> → <date time>`, and only offers opening inside the range remain. |
| 5 | Set state = "Upcoming" and a price range | The result honors all filters together. |
| 6 | Click "Clear filters" | The full list returns, and the URL query is empty. |

### TS-002: Pooled purchase confirmed by webhook, receipt QR
**Priority:** Critical
**Preconditions:** Logged in as player1. A live pooled drop with available stock.
**Mapped Tasks:** Task 5, Task 6, Task 7, Task 8, Task 12

| Step | Action | Expected Result |
|------|--------|-----------------|
| 1 | Open the live pooled offer and reserve quantity 2 | The reservation panel shows a 7:00 countdown. Available stock drops by 2. |
| 2 | Click "Pay" | The browser lands on the payment-mock pay page (127.0.0.1:4300). |
| 3 | Click "Succeed" | The browser returns to `/checkout/return`, which shows "Waiting for payment confirmation", then "Confirmed". |
| 4 | Open "My purchases" | A row shows the offer, quantity 2, time and status Confirmed. |
| 5 | Open its receipt | A dialog shows the receipt ID and a QR code. A phone or decoder reading the QR gives the same receipt ID. |

### TS-003: Numbered stock with the keyboard serial picker
**Priority:** High
**Preconditions:** player1 in window A, player2 in window B (separate browser context). A live numbered drop.
**Mapped Tasks:** Task 5, Task 12

| Step | Action | Expected Result |
|------|--------|-----------------|
| 1 | A: open the numbered offer, Tab into the serial grid, move with arrow keys, press Space on two free serials | Both cells are marked selected. The legend shows free, reserved by others, reserved by me and sold. |
| 2 | A: reserve | Those cells show "reserved by me", and a countdown appears. |
| 3 | B: open the same offer | Those serials show "reserved by others" and cannot be selected. |
| 4 | B: choose "Any available" with quantity 1 and reserve | B gets a free serial that is neither of A's. |

### TS-004: Upcoming drop cannot be reserved before it opens
**Priority:** High
**Preconditions:** Logged in as player1. A drop opening within a few minutes (demo drop A).
**Mapped Tasks:** Task 4, Task 5, Task 12

| Step | Action | Expected Result |
|------|--------|-----------------|
| 1 | Open the upcoming offer | A countdown to opening is shown, and the Reserve button is disabled. |
| 2 | In DevTools, `fetch('/api/reservations', {method:'POST', …})` for this offer | The response is 409 with code `DROP_NOT_OPEN`. Stock is unchanged. |
| 3 | Wait for the countdown to reach 0 | The page refetches and the state becomes Live. Reserve is enabled. |

### TS-005: Failed and slow payments
**Priority:** High
**Preconditions:** Logged in as player1 with two active reservations (two live offers).
**Mapped Tasks:** Task 6, Task 7, Task 12

| Step | Action | Expected Result |
|------|--------|-----------------|
| 1 | Pay reservation 1 and click "Fail" | The return page shows "Payment failed". No new row appears in My purchases. The units stay held until expiry. |
| 2 | Pay reservation 2 and click "Slow" | The return page shows "Waiting for payment confirmation" for about 15 s, then "Confirmed". |

### TS-006: Gift with a one-time claim link
**Priority:** Critical
**Preconditions:** player1 logged in. Mailpit at 127.0.0.1:58025.
**Mapped Tasks:** Task 8, Task 12

| Step | Action | Expected Result |
|------|--------|-----------------|
| 1 | player1 reserves a live offer with "Gift to player ID" = `player2` and pays "Succeed" | The return page shows "Confirmed". |
| 2 | Open Mailpit | An email to player2 contains a `/claim/<token>` link. |
| 3 | Log in as player3 and open the link | The page shows "Gift not found". |
| 4 | Log in as player2 and open the link | The page shows the gift (offer, quantity, from player1) and the receipt QR. |
| 5 | Open the link again as player2 | The page shows "This link was already used". |
| 6 | player2 opens My purchases | The gift is listed as "Gift from player1". |

### TS-007: Back office, role protection and live stock
**Priority:** Critical
**Preconditions:** Windows A (admin) and B (player1).
**Mapped Tasks:** Task 3, Task 9, Task 13

| Step | Action | Expected Result |
|------|--------|-----------------|
| 1 | B: navigate to `/admin` | The page shows "No access". `fetch('/api/admin/drops')` returns 403. |
| 2 | A: create a drop with pooled stock 20, price, opening now+1 min, end now+1 h and limit 2 | The drop appears in the list as Upcoming with available 20. |
| 3 | After it opens, B reserves 2 units of it | Within about 2 s, A's live stock view shows available 18, reserved 2, sold 0, without a manual reload. |
| 4 | B pays "Succeed". A opens "Orders & payments". | The row shows player1, quantity 2, time, status Succeeded and the webhook history (event ID, type, delivery count, outcome). |

## Progress Tracking

- [x] Task 1: Repo foundation and dev stack
- [x] Task 2: Schema, migrations, seed
- [x] Task 3: Clock, auth, roles, verify hooks
- [x] Task 4: Catalog API with filters, drop state, static cache
- [x] Task 5: Inventory, reservations, limits, expiry
- [x] Task 6: Payment mock provider
- [x] Task 7: Checkout, webhooks, payment state machine, orders, receipts
- [x] Task 8: Gifts, claim links, My purchases
- [x] Task 9: Back-office API
- [x] Task 10: Four proof tests and the verify skill
- [x] Task 11: Web theme, component layer, shell, login, catalog
- [x] Task 12: Web player flows
- [x] Task 13: Web back office
- [x] Task 14: Docs and final verification
- [x] Task 15: Fix the findings of the adversarial review
- [x] Task 16: Seed loads its history through InventoryService (invariant 3)

**Total Tasks:** 16 | **Completed:** 16 | **Remaining:** 0

## Implementation Tasks

### Task 1: Repo foundation and dev stack

**Objective:**
- The first commit holds `CLAUDE.md`, `AI_LOG.md` (with this session's prompt and answers appended), the plan files and `.gitignore`.
- The same task builds the npm-workspace skeleton (api, payment-mock, web, proof) with TypeScript, ESLint and Vitest. Each app answers `/health`.
- docker compose brings up all services with generated secrets and the `test` and `proof` runner profiles.

**Files:**

- Create: `.gitignore`, `.dockerignore`, `package.json` (workspaces `apps/*`, `proof`), `tsconfig.base.json`, `eslint.config.mjs`
- Create: `apps/api/package.json`, `apps/api/tsconfig.json`, `apps/api/.swcrc`, `apps/api/vitest.config.ts`, `apps/api/src/main.ts`, `apps/api/src/app.module.ts`, `apps/api/src/health.controller.ts`, `apps/api/Dockerfile`
- Create: `apps/payment-mock/package.json`, `apps/payment-mock/tsconfig.json`, `apps/payment-mock/src/main.ts`, `apps/payment-mock/Dockerfile`
- Create: `apps/web/package.json`, `apps/web/tsconfig.json`, `apps/web/vite.config.ts`, `apps/web/index.html`, `apps/web/src/main.tsx`, `apps/web/nginx.conf`, `apps/web/Dockerfile`
- Create: `proof/package.json`, `proof/vitest.config.ts`, `docker/tools.Dockerfile`, `docker-compose.yml`, `README.md` (skeleton: what it is, run, ports)
- Modify: `AI_LOG.md` (append section "5. Build session (/spec)": the prompt `/spec file:///…AC11_TeamLeader_DropVault_Candidate_Brief.pdf` word for word, plus a table of the seven answers quoted exactly)
- Test: `apps/api/test/health.test.ts`

**Key Decisions / Notes:**

- **First commit:** `git add CLAUDE.md AI_LOG.md docs/plans .gitignore` and commit them as the first commit (`docs: CLAUDE.md, AI log, plans`). The scaffold then goes into this task's second commit. This is the one allowed exception to one-commit-per-task, so the history starts with the AI setup. `.gitignore` covers `node_modules`, `dist`, `.env*`, `.DS_Store`, `docs/plans/.annotations/`, `coverage`.
- **Secrets:** a `secrets-init` service (`node:22-alpine`) writes random `db_password` and `webhook_secret` into named volume `dv-secrets` once (`[ -f … ] || node -e "…randomBytes(32)…"`).
  - Postgres uses `POSTGRES_PASSWORD_FILE`.
  - api and payment-mock read the files at start from `*_FILE` env vars.
  - Nothing secret is committed.
- **Compose services:** `db` (postgres:16-alpine), `redis` (redis:7-alpine), `mailpit` (axllent/mailpit, SMTP 1025 internal only, UI → 127.0.0.1:58025), `api`, `payment-mock`, `web` (nginx serving the Vite build, proxying `/api/` → `api:4200/` with the prefix stripped, and falling back to `index.html` for SPA routes such as `/claim/<token>`). Healthchecks plus `depends_on: condition: service_healthy`. `VERIFY_MODE=true` is set on the api in compose (owner decision). The code default is off.
- **Test runners:** `test` and `proof` services sit under profile `tools` and are built from `docker/tools.Dockerfile` (`npm ci` for all workspaces). A service named on the command line starts even under a profile, so `docker compose run --rm --build test` works without `--profile`.
  - `test` mounts `dv-secrets` read-only, reaches `db` and `redis` on the compose network, and uses database `dropvault_test`. Its global setup creates that database if missing, runs migrations and truncates tables per file.
  - Tests never need host Node or host-readable secrets.
  - Do not bind-mount `apps/`: host `node_modules` (macOS swc binaries) would shadow the container's.
- **Vitest for NestJS:** needs `unplugin-swc` + `@swc/core`, and `.swcrc` with `legacyDecorator` and `decoratorMetadata` true (NestJS SWC recipe). Without it, DI by type breaks under Vitest. Build the API with `tsc`.

**Definition of Done:**

- [x] `git log --format='%ae %s'` shows the docs commit first, with author `sashacazachcov91@gmail.com`.
- [x] `docker compose up -d --build` leaves all services healthy (`docker compose ps`). `curl -fsS 127.0.0.1:4200/health` and `curl -fsS 127.0.0.1:4300/health` return `{"status":"ok"}`, and `curl -fsS 127.0.0.1:8180/` returns the web HTML.
- [x] `grep -rniE 'password|secret' docker-compose.yml` shows only `_FILE` paths and no literal values. (Task 2 adds two documented demo-login env values, `SEED_*_PASSWORD` and the proof runner's `ADMIN_PASSWORD`; these are the README test logins, not secrets.)
- [x] Verify: `npm ci && npm run lint && npm run typecheck && docker compose run --rm --build test` (host `npm ci` not re-run; the tools image runs `npm ci` on the same lockfile)

### Task 2: Schema, migrations, seed

**Objective:**
- Create the full PostgreSQL schema through ordered SQL migrations with the constraints that enforce the stock invariants.
- Seed 3 games, about 150 offers (pooled and numbered, all four categories, every drop state), 6 players and 1 admin, plus two demo drops opening 5 and 20 minutes after seeding.
- Write decisions 1 (inventory model) and 7 (data stores) in `DECISIONS.md`.

**Files:**

- Create: `apps/api/src/db/migrations/001_schema.sql`, `apps/api/src/db/migrate.ts`, `apps/api/src/db/seed.ts`, `apps/api/src/db/demo-drops.ts`, `apps/api/src/db/pool.ts`, `apps/api/docker-entrypoint.sh`
- Create: `DECISIONS.md` (decisions 1 and 7, with headings for the rest)
- Test: `apps/api/test/schema.int.test.ts`, `apps/api/test/support/test-db.ts`

**Key Decisions / Notes:**

- **Tables:** `users` (id uuid, username unique lower-case, password_hash, role `player|admin`), `games`, `offers`, `units`, `reservations`, `payments`, `webhook_events`, `orders`, `receipts`, `gifts`, `sessions`, `app_settings`, `schema_migrations`.
- **`offers` columns:** game_id, name, category (`currency_pack|skin|bundle|battle_pass`), price_cents, stock_type (`pooled|numbered`), stock, reserved, sold, per_player_limit, opens_at, ends_at.
- **`offers` constraints:**
  - `CHECK (reserved >= 0 AND sold >= 0 AND sold + reserved <= stock)`
  - `CHECK (ends_at > opens_at)`
  - `CHECK (per_player_limit >= 1)`
  - `CHECK (price_cents > 0)`
- **`units`:** unique `(offer_id, serial)`, status `free|reserved|sold`, `CHECK ((status = 'free') = (reservation_id IS NULL))`.
- **`reservations`:** buyer_id, recipient_id, offer_id, quantity `CHECK (quantity BETWEEN 1 AND 10)`, status `active|confirmed|expired`, expires_at, created_at.
- **Payments, orders, gifts:**
  - `payments`: id uuid, `reservation_id UNIQUE`, buyer_id, amount_cents, currency `CHECK (currency = 'USD')`, status `pending|succeeded|failed|refund_required`, created_at, updated_at.
  - `webhook_events`: `event_id text PRIMARY KEY`, payment_id, type, payload jsonb, delivery_count int default 1, outcome, first_received_at, last_received_at.
  - `orders`: id uuid, `payment_id UNIQUE`, `reservation_id UNIQUE`, buyer_id, recipient_id, offer_id, quantity, created_at.
  - `receipts`: `id text PRIMARY KEY` (22-char base64url of 16 random bytes), `order_id UNIQUE`.
  - `gifts`: `token_hash UNIQUE`, `order_id UNIQUE`, recipient_id, expires_at, claimed_at.
  - `sessions`: `token_hash PRIMARY KEY`, user_id, expires_at.
  - `app_settings`: key, value.
- **Migration runner:** applies files in name order inside a transaction holding `pg_advisory_xact_lock(<constant>)`, so two api replicas cannot race. Seed is idempotent (skips if `games` has rows). Passwords are hashed with Node `crypto.scrypt` (no bcrypt dependency). Seed passwords are test logins and go in the README.
- **Seed shape:** about 150 offers spread over all states relative to the seed's `ClockService`-style now. Numbered offers have ≤300 serials. `demo-drops.ts` re-times "Demo drop A (pooled)" and "Demo drop B (numbered)" to now+5 and now+20 min. Run it with `docker compose exec api node dist/db/demo-drops.js`.
- **Pool:** `pg` Pool `max: 20`. All SQL is parameterized with explicit casts (`$1::uuid`, `$2::int[]`).

**Definition of Done:**

- [x] On a fresh volume, the api start log shows migrations applied and seed done. On a second start, both are skipped.
- [x] `SELECT count(*)` gives 3 games and 140–160 offers, with each state (upcoming, live, sold out, ended) present at seed time and both stock types present.
- [x] A direct `UPDATE offers SET reserved = stock + 1` fails with a check violation (test asserts SQLSTATE `23514`). Setting a unit `free` with a non-null `reservation_id` also fails.
- [x] `DECISIONS.md` has decisions 1 and 7, each with options, choice and trade-off.
- [x] Verify: `docker compose run --rm --build test npm run test -w apps/api -- test/schema.int.test.ts`

### Task 3: Clock, auth, roles, verify hooks

**Objective:**
- Add the injected clock: system time plus a VERIFY_MODE-only offset stored in `app_settings`, so every API instance agrees.
- Add login and logout with an opaque session cookie, a session guard and an admin role guard.
- Add the admin-only test hooks the proof tests need: bulk player creation and clock set or advance.

**Files:**

- Create: `apps/api/src/clock/clock.service.ts`, `apps/api/src/clock/clock.module.ts`, `apps/api/test/support/fake-clock.ts`
- Create: `apps/api/src/auth/auth.controller.ts`, `apps/api/src/auth/auth.service.ts`, `apps/api/src/auth/session.guard.ts`, `apps/api/src/auth/roles.guard.ts`, `apps/api/src/auth/current-user.decorator.ts`
- Create: `apps/api/src/verify/verify.controller.ts` (`POST /admin/test/players`, `GET|PUT /admin/test/clock`, `POST /admin/test/clock/advance`)
- Test: `apps/api/test/auth.int.test.ts`

**Key Decisions / Notes:**

- **Clock:**
  - `ClockService.now(): Promise<Date>` returns system time plus `app_settings.clock_offset_ms`. The offset is read only when `VERIFY_MODE=true`, otherwise it is 0 with no DB read.
  - `ClockService.systemNow()` serves transport and security checks (webhook timestamp tolerance, session expiry) and is never shifted.
  - These are the only reads of the current time in api `src/`. Enforce it with an ESLint `no-restricted-syntax` rule scoped to `apps/api/src/**` except `clock/`. The selectors are `NewExpression[callee.name='Date'][arguments.length=0]` and `CallExpression[callee.object.name='Date'][callee.property.name='now']`, so `new Date(isoString)` parsing stays allowed.
- **Sessions:**
  - `POST /auth/login {username,password}` sets cookie `dv_session` (32 random bytes, base64url, httpOnly, SameSite=Lax, Path=/, 12 h). The DB stores `sha256(token)` only.
  - `POST /auth/logout` deletes the row. `GET /auth/me` returns `{id, username, role}`.
  - The player identity always comes from the session, never from the request body.
- **CSRF:** a global guard rejects state-changing requests whose `Content-Type` is not `application/json` (415), together with SameSite=Lax. Written in the security KPI (Task 14).
- **Guards:** `SessionGuard` returns 401 with no or unknown cookie. `RolesGuard('admin')` on every `/admin/*` controller returns 403 for players.
- **Verify hooks:** when `VERIFY_MODE` is not `true` they return 404. `POST /admin/test/players {count≤600, prefix}` bulk-inserts players and sessions in one statement and returns `[{username, token}]`. Clock endpoints set or advance the offset (≥0 ms) and return `{now}`.

**Definition of Done:**

- [x] Correct credentials give 200 and set the cookie. A wrong password gives 401 with a generic message (no "user not found" oracle).
- [x] No cookie on `GET /auth/me` gives 401. A player cookie on `GET /admin/test/clock` gives 403. An admin cookie gives 200.
- [x] With `VERIFY_MODE=false`, `/admin/test/*` returns 404 even for an admin.
- [x] `POST /admin/test/clock/advance {ms: 60000}` makes the next `ClockService.now()` exactly 60 s ahead of system time, within ±1 s.
- [x] Verify: `docker compose run --rm --build test npm run test -w apps/api -- test/auth.int.test.ts`

### Task 4: Catalog API with filters, drop state, static cache

**Objective:**
- Serve `GET /offers` with search plus combinable filters (games multi-select, category, price range, drop state, opening-time range) and pagination.
- Serve `GET /offers/:id` and `GET /offers/:id/units`.
- Drop state is computed on the server from the clock, opening and end times and counters. Redis caches only static offer fields.
- Write decision 6 (caching).

**Files:**

- Create: `apps/api/src/catalog/catalog.controller.ts`, `apps/api/src/catalog/catalog.service.ts`, `apps/api/src/catalog/drop-state.ts`, `apps/api/src/catalog/catalog-cache.ts`, `apps/api/src/catalog/dto.ts`
- Modify: `DECISIONS.md` (decision 6)
- Test: `apps/api/test/catalog.int.test.ts`, `apps/api/test/drop-state.test.ts`

**Key Decisions / Notes:**

- **Drop state** is a pure function `dropState(now, opensAt, endsAt, stock, reserved, sold)`:
  - `ended` when `now >= ends_at`
  - `upcoming` when `now < opens_at`
  - `sold_out` when `stock - sold - reserved = 0`, which can return to `live` when holds expire (owner decision)
  - `live` otherwise
- **Static cache:** key `catalog:v{version}:{sha1(normalized static filters)}` holds static rows only (id, name, game, category, price, opens_at, ends_at, stock_type, stock), with 60 s TTL. `catalog:version` is incremented by back-office drop creation (Task 9).
- **Never cached:** reserved, sold, available, state.
- **Request flow:** static rows (cache or PG) → one `SELECT id, stock, reserved, sold FROM offers WHERE id = ANY($1::uuid[])` → compute state with `ClockService.now()` → apply the state filter → paginate (default 24, max 100).
- **Redis down:** fall back to PG with a logged warning, without failing the request. Use `ioredis` with `enableOfflineQueue: false` and `maxRetriesPerRequest: 1` (both documented options, so commands fail fast when the connection is not ready), and wrap every cache call in `Promise.race` against a 200 ms timer, so a hung Redis cannot stall the catalog.
- **Public reads:** `GET /offers`, `GET /offers/:id` and `GET /offers/:id/units` are public. The session is optional and used only for `mine`.
- **Filter validation:** class-validator DTO with `whitelist` and `forbidNonWhitelisted`. Games are a uuid list ≤10, category is an enum, prices are ints ≥0 with min ≤ max, ranges are ISO datetimes with from ≤ to, `q` is ≤100 chars matched with `ILIKE` and `%`/`_` escaped.
- **Responses:** every response includes `serverNow` (ISO), so the UI can align countdowns.
- **Units:** `GET /offers/:id/units?from=1&to=500` returns `[{serial, state: free|reserved|sold, mine}]`. `mine` is true only when the optional session owns the holding reservation. The serial window is ≤500.

**Definition of Done:**

- [x] Each filter alone and all combined return exactly the matching seeded offers (test asserts IDs against a direct SQL query).
- [x] State boundaries: at `now = opens_at` the state is `live`. At `now = opens_at − 1 ms` it is `upcoming`. At `now = ends_at` it is `ended`.
- [x] With the cache warm, reserving units in SQL directly and then calling `GET /offers` shows the new `available` and `state` immediately.
- [x] With Redis unreachable (the test builds the cache with `REDIS_URL` pointing at a closed port), `GET /offers` still returns 200 with correct results.
- [x] Verify: `docker compose run --rm --build test npm run test -w apps/api -- test/catalog.int.test.ts test/drop-state.test.ts`
- Deviation from the Key Decisions: `stock` is read live with the counters instead of being cached, because it is an admin-editable counter. The cache holds the other static fields only.

### Task 5: Inventory, reservations, limits, expiry

**Objective:**
- Build `InventoryService`, the only stock writer, and the reservation flow: pooled quantity, chosen serials, or "any available", optionally as a gift to a recipient player ID.
- Reservations are all-or-nothing. They honor opening and end time, a 1–10 quantity, available stock, and the offer's per-recipient limit under parallel requests.
- Holds expire after a configurable TTL (default 7 min), released exactly once by a lazy expire-before-reserve and by a multi-worker-safe sweeper.
- Write decisions 2 and 3.

**Files:**

- Create: `apps/api/src/inventory/inventory.service.ts`, `apps/api/src/inventory/inventory.module.ts`
- Create: `apps/api/src/reservations/reservations.controller.ts`, `apps/api/src/reservations/reservations.service.ts`, `apps/api/src/reservations/expiry.sweeper.ts`, `apps/api/src/reservations/dto.ts`, `apps/api/src/db/tx.ts`
- Modify: `DECISIONS.md` (decisions 2 and 3, the quantity maximum of 10, the lock order)
- Test: `apps/api/test/reservations.int.test.ts`

**Key Decisions / Notes:**

- **`InventoryService` API** (every method takes the open transaction client and `now`):
  - `holdPooled`
  - `holdSerials`
  - `holdAny`
  - `release(reservation)`
  - `sell(reservation)`
  - `createStock(offer)`, used by Task 9
- **Pooled hold:** `UPDATE offers SET reserved = reserved + $n WHERE id = $id AND opens_at <= $now AND ends_at > $now AND stock - sold - reserved >= $n RETURNING id`. Zero rows means the code reads the offer to pick the error code: `DROP_NOT_OPEN`, `DROP_ENDED` or `INSUFFICIENT_STOCK`.
- **Numbered hold:** the same offers update first, then:
  - Chosen serials: `UPDATE units SET status='reserved', reservation_id=$r WHERE offer_id=$o AND serial = ANY($s::int[]) AND status='free'`. A rowCount different from the serial count throws, so the whole transaction rolls back (all-or-nothing).
  - Any available: `… WHERE id IN (SELECT id FROM units WHERE offer_id=$o AND status='free' ORDER BY serial LIMIT $n FOR UPDATE SKIP LOCKED)`.
- **Per-recipient limit:** `SELECT pg_advisory_xact_lock(hashtextextended($recipient || ':' || $offer, 0))`, then sum the quantity of the recipient's reservations on the offer with `status='confirmed' OR (status='active' AND expires_at > $now)`. Reject with `LIMIT_EXCEEDED` if `sum + n > offers.per_player_limit`. The limit is read from the row, never hard-coded.
  - Gifts count toward `recipient_id`. The recipient must exist and have role `player`, otherwise 404 `RECIPIENT_NOT_FOUND`.
- **Reserve transaction order:**
  1. advisory lock
  2. insert reservation (`expires_at = now + TTL`, TTL from env `RESERVATION_TTL_SECONDS`, default 420)
  3. offers
  4. units
- **Holds after ends_at:** a hold made before `ends_at` keeps its full TTL (owner decision).
- **Expiry:** one transaction per reservation: `SELECT … FROM reservations WHERE status='active' AND expires_at <= $now [AND offer_id=$o] ORDER BY expires_at LIMIT 1 FOR UPDATE SKIP LOCKED`, then `UPDATE reservations SET status='expired' WHERE id=$id AND status='active'`, then `inventory.release`.
  - The lazy path runs for the target offer before each reserve, in its own transaction.
  - The sweeper runs every `SWEEP_INTERVAL_MS` (default 5000) through `setInterval` started in `onModuleInit` and cleared in `onModuleDestroy`.
- **Errors:** 409 with a JSON code (`DROP_NOT_OPEN`, `DROP_ENDED`, `INSUFFICIENT_STOCK`, `SERIAL_TAKEN`, `LIMIT_EXCEEDED`) and 400 for validation. Raw DB errors are never exposed.
- **Endpoints:** `GET /reservations/:id` (buyer only), returning `{status, expiresAt, serverNow, serials}`, and `GET /me/reservations?offerId=` (active ones).

**Definition of Done:**

- [x] 100 concurrent pooled reserves of 1 on stock 10 give exactly 10 successes, and the counters end at `reserved=10, sold=0`. Run 3× in the test with a fresh offer each time.
- [x] 20 concurrent reserves of serial #7 give 1 success. 20 concurrent reserves by one player against limit 2 give at most 2 units held. A gift reserve for a recipient already holding the limit is rejected while the buyer can still reserve for themselves.
- [x] A multi-serial request with one taken serial leaves every requested serial and the counters unchanged.
- [x] Boundaries with FakeClock: reserve at `opens_at` succeeds, at `opens_at − 1 ms` gives `DROP_NOT_OPEN`, at `ends_at` gives `DROP_ENDED`. A hold is still active at `expires_at − 1 ms` and is released at `expires_at`.
- [x] Two sweepers plus a lazy expiry running concurrently over 50 due holds release each exactly once (final `reserved` is correct and never negative).
- [x] `GET /reservations/:id` by a session that is not the buyer gets 404 and the body contains no reservation data (no serials, no expiry). The buyer gets 200 with `status`, `expiresAt` and `serverNow`.
- [x] A gift to an unknown username, or to the admin account, gets 404 `RECIPIENT_NOT_FOUND`, and no reservation row is created and the offer counters are unchanged.
- [x] Verify: `docker compose run --rm --build test npm run test -w apps/api -- test/reservations.int.test.ts`
- Deviations from the Key Decisions: `sell` and `createStock` are not in `InventoryService` yet; they arrive with their first callers (Task 7 and Task 9), so no code sits untested. Lazy expiry also runs when a reservation is read (`GET /reservations/:id`), so the countdown screen sees `expired` and the units back in stock at once. Added one test for the lazy path ("next buyer takes the last unit from a due hold"), because the concurrency test passes even if only the sweeper does the work.
- Verified by mutation (each removal failed a named test, then the code was restored byte for byte): advisory lock, free-stock condition, `status = 'free'` guard, serial row-count check, exactly-once expiry guard, expiry boundary, opening boundary, end boundary, lazy sweep, buyer ownership, recipient role, limit counted for the recipient.

### Task 6: Payment mock provider

**Objective:**
- Build the fake payment provider as a small `node:http` service:
  - Create-payment API for the backend.
  - Hosted pay page with Succeed, Fail and Slow.
  - HMAC-signed webhook delivery with retries.
  - A control API that can deliver the same event several times, late, in parallel or out of order. Proof tests and demos use it.

**Files:**

- Create: `apps/payment-mock/src/main.ts`, `apps/payment-mock/src/store.ts`, `apps/payment-mock/src/signing.ts`, `apps/payment-mock/src/deliver.ts`, `apps/payment-mock/src/pay-page.ts`
- Test: `apps/payment-mock/test/mock.test.ts`

**Key Decisions / Notes:**

- **Routes:**
  - `POST /payments {paymentId, amountCents, currency, returnUrl}` registers a payment in memory and returns `{payUrl}`. It is idempotent by paymentId.
  - `GET /pay/:id` returns HTML with three buttons and two chaos checkboxes ("deliver 3×", "send failed after").
  - `POST /pay/:id/{succeed|fail|slow}` schedules delivery (slow = 15 s delay) and 303-redirects to `returnUrl`.
  - `POST /control/payments/:id/deliver {events:[{type, repeat?, delayMs?}], parallel?}`. The `/control/*` routes return 404 unless `VERIFY_MODE=true` (set in compose like the api hooks), so the control surface is off by default in code. Even when on, the mock can only send events it signs for payments it registered, and the api still verifies, validates and state-machines every one.
  - `GET /health`
- **Event:** `{eventId, paymentId, type: 'payment.succeeded'|'payment.failed', amountCents, currency, occurredAt}`. `eventId` is fixed per (payment, type, spec index), so `repeat` re-sends the identical event (same ID). That is the brief's "same webhook several times".
- **Signature:** header `DropVault-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, `${t}.${rawBody}`)>`. The secret comes from `WEBHOOK_SECRET_FILE`. The same scheme is implemented in api Task 7, and the code comments point at each other.
- **Delivery:** POST to `WEBHOOK_URL` (`http://api:4200/webhooks/payment`). Retry non-2xx 3× with backoff of 1, 2 and 4 s. Log event ID, type and status only.
- **Storage:** in memory is acceptable for a mock, and a restart loses pending payments. This is noted in the README.

**Definition of Done:**

- [x] The signature test checks a fixed secret, timestamp and body against a known HMAC hex (computed with `openssl dgst`, not with the code under test).
- [x] `deliver {events:[{type:'payment.succeeded',repeat:3},{type:'payment.failed'}]}` against a local capture server gives 4 POSTs: 3 with an identical `eventId` and a valid signature, then 1 failed.
- [x] With `delayMs`, the order of arrival follows the delays (out-of-order delivery is possible).
- [x] Verify: `docker compose run --rm --build test npm run test -w apps/payment-mock`
- Deviations from the Key Decisions: the routes live in `src/server.ts` (a `createMockServer(config)` factory), not in `main.ts`, so the tests can start the mock on an ephemeral port; `main.ts` only reads the environment. `--passWithNoTests` is removed from the mock's test script. Extra behaviour covered by tests: `parallel: true` sends duplicates at the same moment, an event asked for again later is byte-identical, `returnUrl` must be http(s), the same payment id with other details is 409, the redirect after the slow outcome does not wait for the delivery.
- Verified by mutation (each failed a named test, then restored byte for byte): HMAC formula, VERIFY_MODE gate, fixed event record, delay ordering, parallel mode, retry, non-blocking redirect, conflict on different details, `returnUrl` protocol check. The pay-page test found a bug in the mock's own code: an unknown payment destroyed the socket instead of answering 404, because the 200 header was written before the lookup (fixed: look up first).
- Live check on the compose container: health, register, pay page (3 buttons), and a real delivery to the api over the compose network (no webhook route yet, so 404 and 4 attempts after the 1/2/4 s backoff); the mock's log holds no secret.

### Task 7: Checkout, webhooks, payment state machine, orders, receipts

**Objective:**
- Add checkout (create a payment for an active reservation, then register it with the mock outside any transaction) and the signed webhook endpoint.
- The webhook endpoint verifies the signature before any write, stores each event idempotently and drives an explicit payment state machine. A confirmed payment sells the held units and creates exactly one order with an unguessable receipt.
- A success that arrives after expiry becomes `refund_required` and never re-takes stock.
- Write decisions 4 and 5.

**Files:**

- Create: `apps/api/src/payments/checkout.controller.ts`, `apps/api/src/payments/payments.service.ts`, `apps/api/src/payments/webhook.controller.ts`, `apps/api/src/payments/webhook-signature.ts`, `apps/api/src/payments/payment-state.ts`, `apps/api/src/payments/provider.client.ts`
- Modify: `apps/api/src/main.ts` (`NestFactory.create(AppModule, { rawBody: true })`), `DECISIONS.md` (decisions 4 and 5)
- Test: `apps/api/test/payments.int.test.ts`, `apps/api/test/payment-state.test.ts`

**Key Decisions / Notes:**

- **Checkout:** `POST /reservations/:id/checkout`.
  1. In one transaction: lock the reservation `FOR UPDATE`, require buyer = session user, `status='active'` and `expires_at > now`, then `INSERT payments … ON CONFLICT (reservation_id) DO NOTHING` and read it back. Amount is quantity × price_cents, currency USD.
  2. After commit: `provider.client` POSTs to the mock with a 5 s timeout and returns `{paymentId, payUrl}`. If the mock fails the response is 502. The payment stays `pending` and the hold just expires.
- **URLs:** env vars set in compose:
  - `PAYMENT_PROVIDER_URL=http://payment-mock:4300` (server to server)
  - `WEB_PUBLIC_URL=http://127.0.0.1:8180`, used for `returnUrl = ${WEB_PUBLIC_URL}/checkout/return?payment=<id>` and claim links
  - The mock builds `payUrl` from its own `PUBLIC_URL=http://127.0.0.1:4300`.
- **Webhook:** `POST /webhooks/payment` reads `req.rawBody` (`RawBodyRequest<Request>`).
  - Verify with `crypto.timingSafeEqual` and a 300 s tolerance against `ClockService.systemNow()`. Missing or bad gives 401 with nothing written.
  - Then validate the payload. A payment ID that does not exist gives 404 with nothing written.
- **Webhook transaction:**
  1. `INSERT INTO webhook_events … ON CONFLICT (event_id) DO NOTHING RETURNING event_id`. Zero rows means `UPDATE … SET delivery_count = delivery_count + 1`, return 200 and stop.
  2. Lock the reservation `FOR UPDATE`.
  3. Apply the transition and set `webhook_events.outcome` (`applied|ignored|refund_required|mismatch`).
- **Transitions** live in the pure function `nextPaymentState(current, event, holdActive)`:
  - `pending|failed + succeeded`:
    - hold active (`status='active' AND expires_at > now`) → `succeeded`: `inventory.sell`, insert order, insert receipt.
    - hold expired or released (an active hold with `expires_at <= now` is expired via `inventory.release` in the same transaction first) → `refund_required`.
  - `pending + failed` → `failed`. The hold stays until it expires.
  - `succeeded|refund_required + anything` → ignored (terminal).
  - Amount or currency mismatch → `mismatch`, state unchanged.
- **Payment status update:** conditional on the current status, for example `UPDATE payments SET status='succeeded' WHERE id=$1 AND status = ANY('{pending,failed}')`. Orders `UNIQUE(payment_id)` and `UNIQUE(reservation_id)` are the backstop for "at most one order".
- **Late payment (decision 5):** no stock movement and no refund claimed (the mock has no refund API). The player sees "Payment received after your hold expired; flagged for refund". The back office sees `refund_required`.
- **Read:** `GET /payments/:id` is for the buyer only and returns `{status, orderId?, receiptId?}`.

**Definition of Done:**

- [x] The same signed succeeded event 3× (sequential and concurrent), then a failed event, gives 1 order, payment `succeeded`, offer `sold` +n and `reserved` −n, and the event row's `delivery_count=3`.
- [x] Two different succeeded event IDs for one payment give 1 order. Failed then succeeded while the hold is active gives 1 order. Failed then succeeded after expiry gives `refund_required` with unchanged counters.
- [x] Succeeded at `expires_at` exactly (FakeClock) gives `refund_required`, and the units are released exactly once.
- [x] An unsigned body, a tampered body, a wrong secret or a stale timestamp (>300 s) gives 401, and row counts in every table are unchanged.
- [x] Racing the expiry sweeper against a succeeded webhook for the same hold 50× gives either 1 order or `refund_required`, never both and never negative counters.
- [x] A validly signed event with a new event ID but an `amountCents` or `currency` that differs from the stored payment leaves the payment status and offer counters unchanged, creates no order, and records `webhook_events.outcome = 'mismatch'`.
- [x] Hold kept past the drop end (owner decision 6), with FakeClock: reserve at `ends_at − 1 s`, move now past `ends_at` (the offer state is `ended`) but before the hold's `expires_at`. `POST /reservations/:id/checkout` still returns 201, and a succeeded webhook still sells the held units and creates 1 order. A new reserve on the same offer at that time gets `DROP_ENDED`.
- [x] Verify: `docker compose run --rm --build test npm run test -w apps/api -- test/payments.int.test.ts test/payment-state.test.ts`
- Deviations from the Key Decisions: the webhook transaction (event row, reservation lock, transition, `sell`, order, receipt) lives in `payments/webhook.service.ts`; `payments.service.ts` holds only checkout and the buyer's read, so **Task 8 adds the gift row in `webhook.service.ts` `createOrder`, not in `payments.service.ts`**. Also added: `payments/dto.ts` (webhook body, validated only after the signature), `payments/payments.module.ts`, `WEBHOOK_SECRET_FILE` / `PAYMENT_PROVIDER_URL` / `WEB_PUBLIC_URL` in `AppConfig` (compose already set them), `InventoryService.sell`, and a shared `apps/api/test/support/world.ts` (app + fake clock + players + offers) that Tasks 8, 9 and 10 reuse. One extra rule: the same event id sent for a different payment is `409 EVENT_ID_REUSED` and is not counted as a redelivery. A mismatch is decided before the state machine, so a mismatching event on a final payment is recorded `mismatch`, not `ignored`. Checkout asked again returns the same payment and calls the provider again (the mock treats a repeat registration as the same payment). The player and back-office messages for a late payment belong to Tasks 12 and 13; the api returns `refund_required`.
- Verified by mutation (each failed a named test at the mutated behaviour, then restored byte for byte with `cmp`): signature guard bypass, timestamp tolerance, amount/currency check, event-id/payment link, `ON CONFLICT` on the event row, expiry boundary in the webhook (`>=`) and in checkout (`<`), release of a due hold inside the webhook, terminal `succeeded` state, reservation `FOR UPDATE` in the webhook transaction, `sell` of the serials, checkout buyer check, payment read ownership, provider call inside the checkout transaction. **Not independently proven:** the checkout `FOR UPDATE` and the conditional `AND status = <current>` on the payment update. Both are defence in depth under the webhook's reservation lock, and a payment created for a due hold ends as `refund_required` anyway.
- Two weak tests were found by the mutation runs and fixed, not by reading them: (1) the 50-race test passed even with `sell` broken, because the in-process sweeper always won (the webhook needs an HTTP hop first), so the "order wins" branch never ran; it now starts the sweeper 0 to 9 ms after the webhook (measured 41 orders to 9 refunds at 1.5 ms steps) and fails when the reservation lock is removed. (2) The "no transaction open while the provider is called" check looked only at the last provider call, so a mutant that called it inside the transaction and again after commit passed; it now asserts the single call saw none. Candidate for the "Claude was wrong" case in Task 14.
- Live check on the compose stack (api and payment-mock rebuilt): reserve 2, checkout (`payUrl` on the mock), an unsigned webhook gets 401 and the payment stays pending, then the mock delivered succeeded ×3 and a late failed, all answered 200; the buyer sees `succeeded` with an order and a 22-character receipt id, another player gets 404, counters went `reserved 2 → 0`, `sold 0 → 2`, a second checkout is `409 RESERVATION_ALREADY_PAID`, and Postgres shows `delivery_count 3 / applied`, the failed as `ignored`, and one order.
- Results (fresh): typecheck 0, lint 0, api 60 tests (payments file repeated 3× green), payment-mock 8 tests.

### Task 8: Gifts, claim links, My purchases

**Objective:**
- Add the read side for players: My purchases (orders where the player is buyer or recipient) and the receipt view. Both are enforced by server-side ownership checks.
- A confirmed gift creates a single-use, expiring claim token (stored hashed) inside the confirmation transaction. The link is emailed through Mailpit after commit.
- Only the logged-in recipient can claim it, once (owner decision).

**Files:**

- Create: `apps/api/src/purchases/purchases.controller.ts`, `apps/api/src/purchases/purchases.service.ts`, `apps/api/src/gifts/gifts.controller.ts`, `apps/api/src/gifts/gifts.service.ts`, `apps/api/src/gifts/mailer.ts`
- Modify: `apps/api/src/payments/webhook.service.ts` (`createOrder`: create the gift row in the confirm transaction; the mail is sent after the transaction commits, from `apply`), `apps/api/src/payments/payments.module.ts` (import the gifts module)
- Test: `apps/api/test/purchases-gifts.int.test.ts`

**Key Decisions / Notes:**

- **My purchases:** `GET /me/purchases` returns orders `WHERE buyer_id = $me OR recipient_id = $me`, plus `refund_required` payments where `buyer_id = $me`. Each row has `{offer, quantity, serials, createdAt, status, receiptId, giftFrom?, giftTo?}`.
- **Receipts:** `GET /receipts/:id` returns 404 unless the session user is the buyer or recipient. A 404 rather than 403 means the endpoint leaks nothing to non-owners. The QR payload is the receipt ID itself.
- **Gift token:**
  - 32 random bytes, base64url. Store `sha256` only.
  - `expires_at = now + GIFT_CLAIM_TTL_HOURS` (default 72).
  - The plain token exists only in memory until the post-commit email.
  - Email via nodemailer → `mailpit:1025` with a link to `${WEB_PUBLIC_URL}/claim/<token>`. A send failure logs `gift mail failed for order <id>` without the token. The gift is still in the recipient's My purchases. An outbox is written as a pre-production item.
- **Claim:** `POST /gifts/claim {token}` (session required): `UPDATE gifts SET claimed_at=$now WHERE token_hash=$h AND recipient_id=$me AND claimed_at IS NULL AND expires_at > $now RETURNING order_id`. If that updates nothing, a follow-up read gives:
  - 404 `GIFT_NOT_FOUND` when the token is unknown or belongs to another recipient
  - 410 `GIFT_ALREADY_CLAIMED`
  - 410 `GIFT_EXPIRED`

  A success returns the gift and `receiptId`.

**Definition of Done:**

- [x] Player B gets 404 on player A's receipt. B's `/me/purchases` contains none of A's orders, unless B is the gift recipient, in which case it shows `giftFrom = A`.
- [x] Claim by the recipient gives 200. A second claim gives 410 `GIFT_ALREADY_CLAIMED`. Another player using a valid token gives 404, and the token stays unclaimed. Claiming at `expires_at` (FakeClock) gives 410 `GIFT_EXPIRED`.
- [x] After a gift purchase in the running stack, the Mailpit API (`GET 127.0.0.1:58025/api/v1/messages`) shows one message to player2 with a `/claim/` link, and `docker compose logs api` contains no token.
- [x] Verify: `docker compose run --rm --build test npm run test -w apps/api -- test/purchases-gifts.int.test.ts`
- Deviations from the Key Decisions: `nodemailer ^10.6.6` is the one new dependency (its own types, no runtime dependencies, Node 20 or newer; only the lockfile was updated on the host). `AppConfig` gained `giftClaimTtlMs` (`GIFT_CLAIM_TTL_HOURS`), `smtpHost`, `smtpPort` (compose already set `SMTP_*`). Everything the mail needs, the token and the names, is produced inside the confirmation transaction as a `NewGift`, so after commit `WebhookService.apply` only calls `GiftsService.deliver(gift)`. That call is **not awaited**, so the provider's webhook never waits for a mail server; a failure is logged as `gift mail failed for order <id> (<error name>)`, never with the token or the error message. Players have no stored email, so the address is derived as `<username>@players.dropvault.test`. A purchase for oneself creates no gift and no mail. `GET /me/purchases` rows carry `orderId`, `paymentId`, `amountCents`, `currency` as well; `POST /gifts/claim` returns `{claimedAt, purchase}`; `GET /receipts/:id` answers 404 for a malformed id as well as for someone else's receipt, and `/me/purchases` and the claim are player-only (admin gets 403). `startWorld(config, overrides)` can now replace providers (the tests replace the mailer with a recording fake).
- Verified by mutation (each failed a named test at the mutated behaviour, then restored byte for byte with `cmp`): the ownership filter of the purchases list (the player saw all 480 rows), the receipt-only ownership check, the refund rows being buyer-only, claim expiry boundary (`>=`), `claimed_at IS NULL` (second claim and ten parallel claims both succeeded), the recipient check on claim, gift creation for self-purchases, the token in a log line, the `.catch` on the mail promise, and the `player` role on claim. **Not independently proven:** the gift row sharing the order's transaction (it uses the same client, so it is structural), the `gifts_token_hash_check` that stops a plain token being stored (a database constraint), and the direction of `giftFrom` / `giftTo` beyond the assertions on one gift.
- Corrections while testing: my first claim test expected the buyer to get `GIFT_ALREADY_CLAIMED` on a claimed gift; the code was right (the plan says another player's token is `404`, which also hides the claim state), so the test changed. The admin session (12 h) expired when the test moved the fake clock 72 h for the expiry boundary, giving 401 before the role check, so the guard checks run before the jump. Three repeat runs without `--build` used the image from the last mutation batch and showed the two mutant failures again; rebuilt, they are 4 of 4 three times in a row. Repeat and mutation runs now always use `--build`.
- Live check on the compose stack (api rebuilt with nodemailer and real SMTP to Mailpit): alice reserved 2 for bob and paid, the mock delivered the success twice (both 200) and Mailpit holds exactly one message, to `bob@players.dropvault.test`, subject "alice sent you a gift on DropVault", with the claim link. carol and alice (the buyer) get 404 on that token, bob sees the gift in My purchases before claiming (`giftFrom alice`), claims with 200, a second claim is `GIFT_ALREADY_CLAIMED`, bob reads the receipt (200) and carol gets 404. The real token appears in 0 of the 45 api log lines.
- Results (fresh): typecheck 0, lint 0, api 64 tests (the Task 8 file repeated 3× green), payment-mock 8 tests.

### Task 9: Back-office API

**Objective:**
- Add admin-only endpoints to create a drop (offer details, stock type and quantity, price, opening and end time, per-player limit), list drops with live counters, read one drop's stock for polling, and list payments with player, quantity or serials, time, status and full webhook history.
- Creating a drop invalidates the catalog cache.

**Files:**

- Create: `apps/api/src/admin/admin.controller.ts`, `apps/api/src/admin/admin.service.ts`, `apps/api/src/admin/dto.ts`
- Modify: `apps/api/src/inventory/inventory.service.ts` (`createStock`: for numbered drops, `INSERT INTO units SELECT … generate_series(1, $n)`)
- Test: `apps/api/test/admin.int.test.ts`

**Key Decisions / Notes:**

- **Controller:** `@UseGuards(SessionGuard, RolesGuard)` with `@Roles('admin')`.
- **Create drop:** `POST /admin/drops` validates:
  - `gameId` exists
  - name 3–80 chars
  - category enum
  - `priceCents` 1–1,000,000
  - `stockType`
  - `quantity` 1–100,000 for pooled, 1–10,000 for numbered
  - `opensAt < endsAt`
  - `perPlayerLimit` 1–100

  It runs in one transaction: insert offer → `inventory.createStock`, then increment `catalog:version` after commit (a failure is logged, and the TTL backstop covers it).
- **List:** `GET /admin/drops?state=` returns counters and state.
- **Stock:** `GET /admin/drops/:id/stock` returns `{stock, available, reserved, sold, state, serverNow}` straight from PG.
- **Payments:** `GET /admin/payments?offerId=&status=` returns `{paymentId, player, recipient, offer, quantity, serials, createdAt, status, orderId, events:[{eventId, type, deliveryCount, outcome, firstReceivedAt, lastReceivedAt}]}`. A single query aggregates events with `json_agg`, ordered newest first, with limit 200.
- **Own capability:** the proposed back-office capability (pause or resume a live drop) is written in `DECISIONS.md` only.

**Definition of Done:**

- [x] A player cookie gives 403 on every `/admin/*` route. No cookie gives 401 (test iterates over the route list).
- [x] Creating a numbered drop of 300 gives 300 `units` rows `free`, and the offer appears in `GET /offers` right away (cache invalidated).
- [x] Invalid input (ends ≤ opens, limit 0, quantity 0 or above the max) gives 400 with field messages.
- [x] After a duplicated webhook delivery, `GET /admin/payments` shows the event with `deliveryCount=3`.
- [x] Verify: `docker compose run --rm --build test npm run test -w apps/api -- test/admin.int.test.ts`
- Deviations from the Key Decisions: besides the three files in the plan the change adds `admin.module.ts`, registers it in `app.module.ts`, exports `INSTANT_WITH_ZONE` from `catalog/dto.ts` (reused, not copied) and adds two test support modules, `test/support/routes.ts` (reads every controller route from the decorators, so the guard test covers routes added later, including `admin/test/*` with `verifyMode: true`) and `test/support/payments.ts` (fake provider, signed webhook post, reserve-and-checkout), which Task 10 reuses. `createStock` takes the offer row's id, stock type and quantity; for a numbered drop it runs `INSERT ... SELECT ... generate_series(1, n)`, for a pooled one it does nothing (the counter is the offer row, which `AdminService` inserts in the same transaction, as the seed does). The list endpoints have no paging: `GET /admin/drops` carries a `SHORTCUT:` marker (add paging when a back office holds thousands of drops); `GET /admin/payments` is capped at 200 as planned. The numbered ceiling (10,000) cannot be a DTO decorator because it depends on `stockType`, so the service checks it and the DTO checks the 100,000 ceiling; both answer `400 VALIDATION_ERROR` with the field name. A drop that is already over can be created. `GET /admin/payments` adds `amountCents`; serials are listed only while the payment holds or owns them.
- Verified by mutation (each failed a named test at the mutated behaviour, restored byte for byte): catalog cache version not bumped, player role allowed on admin routes, session guard removed (anonymous 401 became 403), events oldest first, payments oldest first, window check `<` instead of `<=` (the DB CHECK then answers 500), numbered ceiling `>=`, numbered ceiling removed, state filter ignored, `available` reported as `stock`, game check removed (FK error 500), name not trimmed, serial list one short, serials never listed, order id always null, recipient shown as buyer, `created_at` from SQL `now()`, payment `status` filter ignored, `offerId` filter ignored, cap 300, missing 404 on the stock route, no uuid pipe on the stock route, and `BEGIN` removed from `withTransaction` (the new rollback test left an offer behind: 164 against 163). Two of my mutants were bad and were redone: replacing both uses of `$10` made every create fail (masking three others), and removing the session guard locked the admin out (masking three others).
- Found while testing: the seed already holds hundreds of payments, so the oldest-first mutant returned 200 old seed rows and none of the test's own, and the cap test would pass without its own 205 inserted rows; the insert stays so the cap test does not depend on the seed's size. My first payments test also left out `webPublicUrl`, which checkout rightly refuses (500 `WEB_PUBLIC_URL is not set`).
- Live check on the compose stack (api rebuilt): anonymous 401, player 403, a numbered drop of 300 created (201) and listed in `GET /offers` at once (0 before, 1 after, through the real Redis cache), 300 free serials visible to a player, after alice reserved 2 the admin stock read `{stock 300, available 298, reserved 2, sold 0, state live}`, `quantity 10001` and `endsAt = opensAt` give 400 with the field named, `GET /admin/payments` returns 200 rows with the seeded webhook history (`payment.succeeded`, `applied`, 2 deliveries). The dev database now holds one extra drop named "Live Check ..." with a lapsed hold (no delete endpoint by design).
- Results (fresh): typecheck 0, lint 0, api 70 tests (admin file: 6), payment-mock 8. **Not independently proven:** that the pause/resume capability exists (it is written in `DECISIONS.md` only, as planned), and the 100,000 pooled ceiling (the DTO `@Max`, only its first rejected value 100,001 and accepted value 100,000 are asserted, no mutant was run on it).

### Task 10: Four proof tests and the verify skill

**Objective:**
- Write the four mandatory proof tests as a black-box suite against the running stack through the public API, the admin verify hooks and the mock control API. It needs no DB access and no webhook secret.
- Add a summary reporter that prints pass or fail with stock numbers.
- Add the `verify-dropvault` skill that runs the suite and reports.
- Each guard is shown to fail without itself in a disposable change.

**Files:**

- Create: `proof/src/client.ts`, `proof/src/report.ts`, `proof/test/1-pooled-no-oversell.proof.test.ts`, `proof/test/2-serial-and-limit.proof.test.ts`, `proof/test/3-webhook-idempotency.proof.test.ts`, `proof/test/4-expiry-controlled-clock.proof.test.ts`, `proof/Dockerfile` (or the `docker/tools.Dockerfile` target)
- Create: `.claude/skills/verify-dropvault/SKILL.md`
- Modify: `docker-compose.yml` (`proof` service env `API_URL=http://api:4200`, `MOCK_URL=http://payment-mock:4300`, admin login from env)

**Key Decisions / Notes:**

- **Setup per test:** log in as admin, create its own `[proof]` drop through `POST /admin/drops`, using `opensAt = GET /admin/test/clock now`. Create players with `POST /admin/test/players`.
- **Proof 1:** pooled stock 50, limit 1, 500 players each run the full flow in parallel (`Promise.all` over 500 async flows: reserve 1 → if 201, check out → trigger `deliver succeeded` on the mock; a 409 ends that flow). This matches the brief's "500 parallel reserve-and-pay attempts". Poll `GET /admin/drops/:id/stock` every 250 ms for up to 30 s until `sold=50`. Assert:
  - 450 `INSUFFICIENT_STOCK`
  - 50 payments `succeeded` with 50 orders
  - `available=0, reserved=0, sold=50`
- **Proof 2:**
  - (a) numbered stock 10, 20 players reserve serial #7 in parallel: 1 winner, and after paying #7 is sold once.
  - (b) pooled stock 100, limit 2, one player sends 20 parallel reserves of 1: ≤2 succeed and `reserved ≤ 2`.
- **Proof 3:** reserve 1, check out, mock `deliver {events:[{type:succeeded,repeat:3},{type:failed}], parallel:false}`, then wait for 4 deliveries visible in `/admin/payments`. Assert 1 order, status `succeeded`, `sold=1, reserved=0`.
- **Proof 4:**
  1. Stock 2, limit 2, player A reserves 2 (`available=0`).
  2. `POST /admin/test/clock/advance {ms: expiresAt − serverNow + 1000}`.
  3. Player B reserves 2 and gets 201. A's reservation is `expired`, and stock reads `reserved=2, sold=0`.
  4. `afterAll` resets the clock offset to 0.
- **Report:** a custom Vitest reporter prints one line per proof: `PASS|FAIL  proof N  stock=… sold=… reserved=… available=…`.
- **Skill:** runs `docker compose ps` (stack up?), then `docker compose run --rm --build proof`, and relays the report table verbatim. It never edits code.
- **Negative check (CLAUDE.md):** in a scratch edit, remove one guard at a time, rebuild the api, run the matching proof and record that it fails. Revert with Edit and re-run green. Record each outcome in the commit message. No `git stash`. Expected failure modes:
  - **Pooled stock condition** (`stock - sold - reserved >= $n`): the `CHECK` constraint still blocks oversell. Proof 1 must still fail, because its responses become 500/`23514` instead of exactly 450 `INSUFFICIENT_STOCK`, which proves the test watches the guard. Then also drop the `CHECK` in a scratch migration on a throwaway volume (`docker compose -p dvneg …`, `down -v` afterwards) and record the sold count above 50.
  - **`status='free'` condition:** proof 2a gets more than 1 winner for serial #7. Deterministic: row locks serialize the updates, but each one succeeds.
  - **Advisory lock:** proof 2b gets more than 2 units. This is a race. Run up to 5 times and record the first failing run.

**Definition of Done:**

- [x] `docker compose run --rm --build proof` exits 0 three runs in a row, and each run prints 4 PASS lines with stock numbers.
- [x] With each guard removed in turn, the matching proof fails (1, 2a, 2b). After restoring, all pass.
- [x] The skill file states the commands it runs and the report format. Following it in Claude Code produces the report.
- [x] Verify: `docker compose up -d --build && docker compose run --rm --build proof`
- Deviations from the Key Decisions: the suite lives in the existing `proof/` workspace (config and vitest config came from Task 1; `proof/package.json` no longer passes with no tests). Files: `proof/src/client.ts` (black-box client: login, `[proof]` drop creation at the api clock, players, clock hooks, mock deliver, `settle` polling that returns the last value so a timeout becomes an assertion with real numbers), `proof/src/report.ts` (reporter reading `task.meta.proof`), four test files. Proof 2b asserts exactly 2 units and 18 `LIMIT_EXCEEDED` (stricter than the brief's "at most 2": a correct system yields exactly 2, and a transient 500 would also show). Proof 1 also asserts 50 distinct order ids; proof 2a also asserts the other nine serials stay free and the payment lists serial 7; proof 3 also reads the buyer's `/me/purchases` (one confirmed order, one receipt) and the event outcomes (`applied` x3 deliveries, late failed `ignored`); proof 4 first waits for the stock to read `reserved=0 available=2` (the sweeper, 5 s) before player B reserves, so "units return to stock" is asserted and not implied. Each test records its label first and its stock numbers before asserting. The report prints one line per proof (proof 2 carries both 2a and 2b) and ends `ALL PROOFS PASSED`. The `proof` compose service needed no change. Drops are open for one hour of api time and stay in the catalog labelled `[proof]`.
- Negative checks, all with the correct code restored byte for byte afterwards and the api rebuilt on it (no `git stash`; sources compared with `cmp`): with all five guards removed at once in the running stack (they hit different proofs) every proof failed at its own assertion. **Proof 1**, stock condition `stock - sold - reserved >= n` removed: still `sold=50` because the CHECK holds, but the 450 refusals were `INTERNAL_ERROR` instead of `INSUFFICIENT_STOCK`. **Proof 2a**, `status = 'free'` removed from the serial hold: 10 winners for serial 7 (the other 10 `INTERNAL_ERROR` from the CHECK) instead of 1. **Proof 2b**, advisory lock removed: failed on the first run, one player got 18 units against a limit of 2. **Proof 3**, `succeeded` no longer final in the state machine: payment ended `failed`. **Proof 4**, expiry select disabled: stock stayed `reserved=2 available=0` after the clock moved. Then, in a throwaway compose project `dvneg` (own network, volumes and no published ports; torn down with `down -v --rmi local`, no containers, volumes or networks left), with the stock condition removed **and** `offers_counters_check` dropped: proof 1 failed with 500 purchases, `sold=500 available=-450`, while proofs 2 to 4 still passed there. Two guards beyond the plan's list (proof 3's terminal state, proof 4's expiry) were also proven. **Not independently proven:** the webhook event dedup (`webhook_events` primary key) on its own, because the terminal state and the unique order per payment back it up; the mock-side repeat; and the sweeper lock `FOR UPDATE SKIP LOCKED` under several workers (Task 5's tests cover it).
- Not exercised: following the skill through the Skill tool in Claude Code. A new project skill is only listed when a session starts, so I ran the two commands it contains by hand and its report format is the one the run printed. The skill is a text file with no executable parts.
- Results (fresh): proof run 3 times in a row on the correct code, then once more with the plan's exact command `docker compose up -d --build && docker compose run --rm --build proof`: exit 0, four PASS lines each time (about 7 s per run); typecheck 0, lint 0; the api (70) and payment-mock (8) suites were last run before this task and no api source changed (restored byte for byte).

### Task 11: Web theme, component layer, shell, login, catalog

**Objective:**
- Build the React app's own design layer on MUI: a custom theme plus wrapper components in `src/ui`. Pages import only from `src/ui`.
- Add the app shell with routing and session-aware nav, the login page, and the catalog with search, combinable filters, countdowns and pagination.
- Include the own `DateTimeRangeFilter`: one popover where both dates are picked on one calendar and both times beside it.

**Files:**

- Create: `apps/web/src/ui/theme.ts`, `apps/web/src/ui/index.ts`, `apps/web/src/ui/Button.tsx`, `apps/web/src/ui/Panel.tsx`, `apps/web/src/ui/StateBadge.tsx`, `apps/web/src/ui/Countdown.tsx`, `apps/web/src/ui/Money.tsx`, `apps/web/src/ui/StatusViews.tsx` (Loading/Empty/Error), `apps/web/src/ui/DateTimeRangeFilter.tsx`
- Create: `apps/web/src/api/client.ts`, `apps/web/src/api/hooks.ts`, `apps/web/src/app/App.tsx`, `apps/web/src/app/Shell.tsx`, `apps/web/src/app/RequireAuth.tsx`, `apps/web/src/pages/LoginPage.tsx`, `apps/web/src/pages/CatalogPage.tsx`
- Modify: `eslint.config.mjs` (`no-restricted-imports`: `@mui/*` only inside `apps/web/src/ui/**`, and `@mui/x-date-pickers-pro` banned everywhere)

**Key Decisions / Notes:**

- **Theme:** `createTheme` with its own palette (dark "vault" surfaces, one accent, state colors for upcoming, live, sold out and ended), a system font stack, `shape.borderRadius`, and `components` overrides for Button, Card, Chip, TextField and Dialog. No default MUI blue.
- **Data fetching:** TanStack Query (`@tanstack/react-query`) handles fetching, refetch after mutation and polling. `client.ts` uses `fetch` with `credentials:'include'` against `/api`, maps JSON error codes to messages, and redirects to login on 401.
- **Countdown:** takes `targetIso` and `serverNow`, computes skew once (`serverNow − Date.now()` at fetch), ticks with one `setInterval` cleaned up on unmount, and calls `onElapsed` (the catalog refetches the offer when an upcoming drop opens).
- **DateTimeRangeFilter:**
  - An MUI `Popover` holds the MIT `DateCalendar` with a custom `slots.day`, built on `PickerDay` in `@mui/x-date-pickers` v9 (`PickersDay` in v8; use what the installed version exports). The day slot paints start, end and in-range.
  - Click 1 sets the start, click 2 sets the end, and a click before the start restarts.
  - Two MIT `DigitalClock` lists (From time, To time) sit beside it in the same popover, with Apply and Clear.
  - It uses `LocalizationProvider` + `AdapterDayjs`. The value is `{from?: ISO, to?: ISO}`. It is keyboard reachable (calendar keyboard nav, Tab to the clocks).
- **Catalog:** filters sync to URL search params. Search is debounced at 300 ms. The game multi-select uses MUI Autocomplete `multiple` inside `ui`. Price min and max are numeric fields. Cards show state badge, remaining stock and countdown. Loading, empty and error states are handled. Pagination uses the API's page and total.

**Definition of Done:**

- [x] TS-001 passes in the browser (real Chrome driven by playwright-core, because the chrome-devtools MCP was locked; see the note below), and a screenshot shows the custom theme, not default MUI.
- [x] `grep -rn "@mui/" apps/web/src --include=*.tsx | grep -v "src/ui/"` returns nothing, and lint enforces it.
- [x] Opening-time filtering in the UI matches `GET /api/offers?opensFrom=…&opensTo=…` for the same range.
- [x] Verify: `npm run lint && npm run typecheck -w apps/web && npm run build -w apps/web && docker compose up -d --build web`
- Deviations from the Key Decisions: (1) **`GET /games`** (public, `[{id, slug, name}]` by name) was added to the api, test first in `apps/api/test/catalog.int.test.ts`; the game multi-select and Task 13's create-drop form need the list and nothing exposed it. (2) `Countdown` takes `skewMs` (server time minus browser time, measured in the query function when the response arrives) instead of `serverNow`: a value computed at render time goes wrong when a cached response is shown later. It calls `onElapsed` once per target, so a refetch that changes the skew cannot loop. (3) Extra `ui` files the pages needed: `Layout.tsx` (Page, Stack, CardGrid, FieldGrid, Panel, Heading, Text), `Fields.tsx` (TextInput, SelectInput, MultiSelect, Pagination), `TopBar.tsx` (skip link, nav, `<main>`), `UiProvider.tsx`; plus `api/types.ts` and `hooks/useDebouncedText.ts`. (4) The shell shows only the Catalog link; My purchases and Back office are added with their pages. Cards do not link to an offer page yet (Task 12). (5) Every page except `/login` is behind `RequireAuth` (a layout route), although the catalog API is public; TS-001 starts signed in. (6) The browser's `@mui/*` boundary is two ESLint blocks (`BASE_LIBRARY` for everything but `src/ui`, `PRO_PICKERS` for all of `apps/web`); the Pro pickers are banned inside `ui` too.
- Browser verification, **not** with the chrome-devtools MCP: its profile was locked by another Chrome that is not this session's (PID 50039, up 8 days), so `new_page` and `list_pages` failed; I did not kill it. `playwright-cli`, `agent-browser` and Claude-in-Chrome were not installed. I installed `playwright-core` into a scratch folder under the job's tmp (outside the repo) and drove a separate headless instance of the installed Google Chrome with a throwaway profile (no PID left running afterwards). The driver (`ts001.mjs`, not committed) clicks, types and presses keys; it does not just load pages. It signs in as `alice` and walks TS-001 steps 1 to 6, comparing every result with a recomputation done in the driver from the unfiltered API list, not with the server's own filter. Plus: redirect to `/login?next=%2F`, a wrong password, a ticking countdown, the keyboard-only range flow, sign-out, and a 390 px viewport. Result: 34 of 34 checks in five consecutive runs (three before the touch-target change, two after it, the last two on the final build), and the phone checks (no horizontal overflow, the popover fits).
- Bugs the browser run found and fixed: (a) a filter was lost when two debounced fields committed close together (priceMin vanished when priceMax committed): the timer called the `commit` captured at the keystroke, and react-router's `setSearchParams` closes over that render's URL; now the timer calls the latest commit and `update` builds from `window.location.search`. (b) Sign-out never left the page: `client.clear()` followed by `setQueryData` made a new `me` query while the mounted watchers stayed on the removed one; now `me` is set in place and only the other cached answers are removed, and only after the server confirms. (c) The two time lists were both named "Select time" for assistive technology; each column now sets its own name (`From time`, `To time`). (d) Touch targets: buttons, fields and pagination were 32 to 40 px; the theme now sets 44 px.
- Design checks: contrast computed (not eyeballed) for every text colour on the surface it sits on, all at least 4.5:1 (lowest: the Ended badge on a card, 5.46:1). The screenshot of the filtered catalog and the open range control shows the dark vault surfaces, gold accent and outlined state badges (not the default MUI blue). `impeccable` is not installed, so the design-detector pass was skipped. No stripe borders, gradient text or hero metrics.
- Not verified / known limits: the pagination controls were seen in the 390 px layout but not clicked through to another page in the browser (the page query is covered by the URL and the API); no automated frontend unit tests (the plan's check is the browser run); calendar day cells (36 px) and the combobox arrow (28 px) keep the picker library's own sizes; one 704 kB JS chunk.
- Results (fresh): typecheck 0 (all workspaces), lint 0, web build 0; api suite 71 passed (10 files); the four proofs pass against the rebuilt stack (exit 0); the `no-restricted-imports` rule was seen to fire on a throwaway page importing `@mui/material` and `@emotion/react` and on a `ui` file importing `@mui/x-date-pickers-pro` (probe files deleted); the plan's grep for `@mui/` outside `src/ui` returns 0 lines.

### Task 12: Web player flows

**Objective:**
- Build the offer page with reserve (pooled quantity, the own keyboard-operable `SerialPicker`, "any available", optional "Gift to player ID") and the reservation panel with a server-aligned countdown and expired state.
- Pay redirects to the mock. The checkout return page polls the authoritative payment status and never confirms optimistically.
- Add My purchases with the receipt QR dialog and the gift claim page.

**Files:**

- Create: `apps/web/src/ui/SerialPicker.tsx`, `apps/web/src/ui/ReceiptQr.tsx`
- Create: `apps/web/src/pages/OfferPage.tsx`, `apps/web/src/pages/CheckoutReturnPage.tsx`, `apps/web/src/pages/PurchasesPage.tsx`, `apps/web/src/pages/ClaimGiftPage.tsx`
- Modify: `apps/web/src/api/hooks.ts`, `apps/web/src/app/App.tsx` (routes)

**Key Decisions / Notes:**

- **SerialPicker:** `role="grid"` with rows of 20 and cells as `role="gridcell"` buttons with a roving `tabIndex`.
  - Keys: arrows move, Home and End jump, Space or Enter toggles, PageUp and PageDown change the 500-serial window.
  - Cell states: free, reserved by others, reserved by me, sold, selected. Each has a visual style plus an `aria-label` (`Serial 7, reserved by you`).
  - Selection is capped at `min(10, limit remaining)`. A legend is included.
- **Reserve:** the button is disabled while the request is pending (prevents duplicate submits) and while the drop is not live. After success or error, invalidate the offer, units and reservation queries (authoritative refresh). Server error codes map to inline messages.
- **Reservation panel:** shows the countdown to `expiresAt`. At 0 it refetches the reservation, shows "Hold expired — units returned to stock" and disables Pay. Pay calls `POST /api/reservations/:id/checkout`, then `window.location.assign(payUrl)`.
- **CheckoutReturnPage:** polls `GET /api/payments/:id` every 1.5 s until `succeeded | failed | refund_required`, then stops (cleanup on unmount). Each status has its own message. It never trusts query params for status.
- **Receipts and claims:** `ReceiptQr` uses `qrcode.react` (`QRCodeSVG`) with value = receipt ID. `ClaimGiftPage` requires login (redirect with return path), then `POST /api/gifts/claim` once. It shows the gift and QR, or the not-found, already-used or expired message.

**Definition of Done:**

- [x] TS-002, TS-003, TS-004, TS-005 and TS-006 pass in the browser (real Chrome driven by playwright-core; see the note on tooling below).
- [x] The SerialPicker is fully operable without a mouse (TS-003 step 1 done with the keyboard only), and the a11y snapshot shows grid roles and labels.
- [x] Double-clicking Reserve sends one request (counted with a request listener, not DevTools: one POST and one hold for both a real double click and two synchronous clicks).
- [x] Verify: `npm run lint && npm run typecheck -w apps/web && npm run build -w apps/web && docker compose up -d --build web`
- Deviations from the Key Decisions: (1) Extra files the pages needed: `pages/ReserveForm.tsx` and `pages/HoldPanel.tsx` (so `OfferPage.tsx` stays small), `ui/Modal.tsx`, `ui/DataTable.tsx`, `ui/Time.ts`, and `Segmented` in `ui/Fields.tsx` for "Pick serials / Any available". (2) Recipient is a **username** ("Gift to player (username)"), not an id: that is what `POST /offers/:id/reservations` takes. (3) The selection cap is `min(10, available, per-player limit - what the player already holds or owns)`; with a recipient typed it is `min(10, available, limit)` because a gift counts toward the recipient. The server stays the authority. (4) The serial grid cells are 44 px (not smaller) and the offer page is `lg` wide so 20 columns fit on a desktop; on a phone the grid scrolls inside its own box. (5) Category labels moved to `api/types.ts` (`CATEGORY_LABELS`) so the catalog and the offer page share them. (6) The shell shows My purchases only for players (the route is player-only on the server). (7) The offer page keeps every hold it has seen and each `HoldPanel` follows its own record (`GET /reservations/:id`), not the active list, see the bug below. (8) `qrcode.react` 4.2.0 (ISC licence) was added for the receipt QR, as the plan named it.
- Browser verification, **not** the chrome-devtools MCP (same reason as Task 11: its profile is held by another Chrome that is not this session's, which I did not touch). Headless system Chrome driven by `playwright-core` from a scratch folder under the job's tmp (outside the repo; `jsqr` and `pngjs` there too). The driver (`ts002_006.mjs`, not committed) logs in through the real form, clicks and types and presses keys, and creates its own fresh drops through the back-office API each run, so it does not depend on leftover data. Every UI result is compared with an independent source: the API (stock, reservation, payment, purchases), Mailpit (the claim email and link), and a QR decoder reading a screenshot of the code. Result on the final build: **69 of 69 checks**, 0 failures. Covered: TS-002 steps 1 to 5 (7:00 countdown matched to the server deadline within 6 s, stock 20 to 18, mock pay page, Confirmed, purchases row, receipt id equal to the API's and to the decoded QR, focus returning to the button), TS-003 steps 1 to 4 with two players (keyboard only: Tab into the grid, arrows, Home, End, Space, Tab to Reserve, Enter), paging with PageDown and PageUp on a 520-serial drop, TS-004 steps 1 to 3 (a direct POST gets 409 `DROP_NOT_OPEN`, stock unchanged, then the page goes Live by itself at the opening), TS-005 (Payment failed, no purchase, units still held; then a slow payment that waits about 15 s and ends Confirmed), TS-006 steps 1 to 6 (mail to bob with the link, carol sees Gift not found, bob sees the gift with a QR that decodes to the receipt id, the second open says already used, "Gift from alice" and "Gift to bob" in the two purchase lists), the expiry state with the controlled clock, and a 390 px layout.
- Bugs and gaps the work found: (a) **My first hold panel lost expired holds.** It listed only the server's active holds and relied on its own countdown to say "expired"; a poll landing between the deadline and the countdown's next one-second tick removes the hold from the list first, so the panel vanishes with no message (found by reasoning about the poll against the tick while planning the browser run, so I fixed it before running; I did not run the old design to watch it fail). Fixed: each `HoldPanel` follows its own record (`GET /reservations/:id`, which expires a due hold on read and returns its true status), so it reports expired, or paid in another tab, whichever happened. (b) **The ref guard on Reserve is needed.** In a throwaway build without it, a real double click and two synchronous clicks each sent two POSTs and made two holds, even though the button disables itself while pending; with it, one each. (c) **My README sentence was wrong.** I had written that a failed payment cannot be retried on the same hold; the state machine (`nextPaymentState`: a failed attempt is not final while the hold lasts) allows it. I read the code, corrected the README and the failure page text, and added a check to the browser run: pay again after Fail on the same hold ends in exactly one confirmed order. (d) Playwright will not click an `aria-disabled` cell, so the "taken serial cannot be selected" check forces the click, as a person could.
- Design checks: contrast computed for every serial-cell state (lowest text pair 5.64:1, borders at least 3.21:1). A screenshot of the picker and one at 390 px were looked at. `impeccable` is not installed, so the design-detector pass was skipped.
- Not verified / known limits: the 7-minute expiry was seen only with the controlled test clock (advancing by 8 minutes), not in real time; no automated frontend unit tests (the plan's check is the browser run); the failure page does not link back to the drop (the payment status carries no offer id); `GET /me/purchases` is not paged, so an account with hundreds of orders gets one long table; the bundle is one chunk of 761 kB (238 kB gzipped).
- Results (fresh, final code): typecheck 0, lint 0, web build 0, `docker compose up -d --build web` 0, browser run 69 of 69, double-submit run 1 POST and 1 hold each. No API code changed in this task.

### Task 13: Web back office

**Objective:**
- Build the admin pages: create a drop (all fields from brief 2.6), a drops list with live stock that polls every 2 s while the drop is live, and an orders and payments list showing player, quantity or serials, time, payment status and expandable webhook history.
- Players see "No access". The server enforces it regardless.

**Files:**

- Create: `apps/web/src/pages/admin/AdminDropsPage.tsx`, `apps/web/src/pages/admin/CreateDropDialog.tsx`, `apps/web/src/pages/admin/AdminPaymentsPage.tsx`, `apps/web/src/app/RequireAdmin.tsx`
- Modify: `apps/web/src/app/App.tsx`, `apps/web/src/app/Shell.tsx` (admin nav only for role admin)

**Key Decisions / Notes:**

- **Polling:** live stock uses `refetchInterval: (data) => data?.state === 'live' || data?.state === 'sold_out' ? 2000 : false`. Polling stops for upcoming or ended drops and when the page unmounts.
- **Create form:** opening and end time use the MIT single `DateTimePicker` (separate fields are allowed here; the one-control rule applies only to the catalog filter). The form validates client-side as a convenience. Server 400 field messages are shown per field.
- **Payments list:** a table with collapsible rows for the webhook events (eventId, type, delivery count, outcome, first and last received). `refund_required` rows are highlighted.

**Definition of Done:**

- [x] TS-007 passes in the browser, including live stock updating within about 2 s without a reload (measured: available 18, reserved 2, sold 0 shown 2016 ms after the player's reserve call, same document, no reload).
- [x] As player1, `/admin` shows "No access", and `fetch('/api/admin/drops')` returns 403 (also `/api/admin/payments` and a `POST /api/admin/drops`: 403, 403, 403).
- [x] Verify: `npm run lint && npm run typecheck -w apps/web && npm run build -w apps/web && docker compose up -d --build web`
- Deviations from the Key Decisions: (1) **No `RequireAdmin.tsx`.** `RequireAuth` already takes `role="admin"`; I reused it and gave its refusal screen the text "No access. This page is for administrators." and a "Back to the catalog" button (the gate renders outside the shell, so without the button a player had no way out). (2) **Polling is per list, not per drop.** `useAdminDrops` polls every 2 s while any listed drop is live or sold out, every 15 s when the list holds only upcoming drops (so an upcoming drop turns Live by itself at its opening), and not at all for ended-only lists or after the page is left. The plan said "stops for upcoming"; I kept a slow poll there because a state that changes at a clock instant would otherwise stay stale. (3) Extra files the pages needed: `ui/DateTimeField.tsx` (the MIT `DateTimePicker` with its own localization provider, 24-hour), `ui/Disclosure.tsx` (native `<details>`, 44 px summary), and small additions to `DataTable` (`rowTone`), `Modal` (`width`) and `SelectInput` (`error`). (4) The drops list and the payments list are paged on the client (20 rows a page) because the API returns them whole; the payments API itself returns at most the newest 200 and the page says so when it reaches that size.
- Browser verification, same tooling as Tasks 11 and 12 (playwright-core driving headless system Chrome from the job's tmp folder; the driver `ts007.mjs` is not committed). Every UI result is compared with the API or a computed style. Result on the final build: **35 of 35 checks**, 0 failures. Covered: TS-007 steps 1 to 4 with an admin and a player in two browser contexts; the three 403s; an empty form showing an error under every field and sending nothing; the date-time fields taking typed digits and the saved instants equalling the typed local minutes exactly; the server's own 400 text landing on the `name` and `price` fields (the first POST was altered on its way out by a route interceptor so the real server answered); the drop listed as Upcoming with 20 available, turning Live without a reload; the polling rates (0 requests in 6 s for an ended-only list, 4 in 7 s for a live one, 0 after leaving the page); after payment the drops list shows sold 2, reserved 0, available 18; the payment row (player, quantity 2, time, $9.98, Succeeded) with its webhook history (event id, `payment.succeeded`, delivered 1 time, outcome applied) staying open through a 5 s refresh; a late payment (hold expired by the controlled clock, then Succeed) ending as `refund_required` with no order, listed under that filter with its words and a tint, and the return page saying it arrived after the hold expired; paging (20 rows, page buttons, a different older row on page 2); and a 390 px layout with no sideways scroll and the dialog inside the screen.
- Bugs and gaps the work found: (a) **The create dialog clipped its first field labels.** MUI removes the content's top padding after a title, so "Game" and "Category" were cut off; seen in the first screenshot, fixed with top padding in `Modal`, and a check now compares the label's top with the content box (226 vs 209). (b) **The payments page rendered every payment in one table** (a 16,598 px page in the first screenshot); fixed with 20-row paging and a check on the row count. (c) **A player on `/admin` had no way back** (found by reading the gate, which renders outside the shell); fixed with the button, and the driver checks it. (d) The driver itself failed twice on selectors (a label that is not a `<label>`, a table not yet rendered); those were test-script faults, not page faults.
- Design checks: text on the tinted `refund_required` row computed at 5.10:1 for the muted text and 10.95:1 for the main text on the raised surface (the lowest of the three surfaces the table can sit on); the status is also written in words, so colour is not the only signal. Screenshots of the filled dialog, the error state and the 390 px page were looked at. `impeccable` is not installed, so the design-detector pass was skipped.
- Not verified / known limits: the payments page shows only the newest 200 payments (the API's cap), and on this database the cap is reached, so older payments are not visible in the back office (the page says so: "The server returns at most the newest 200; older ones are not listed", read from the page in a separate probe run, not part of the 35 checks); a numbered-stock payment row (the `Serials ...` line) and a gift row (the `Gift for ...` line) were not exercised in the browser; the drops list is not paged by the API (about 250 drops are fetched at once on this database); the calendar's day cells are 36 px and the picker's own buttons are the library's size, below the 44 px target; the date field shows the library's `MM/DD/YYYY hh:mm` order whatever the browser language; the bundle is one chunk of 904 kB (278 kB gzipped); no automated frontend unit tests.
- Results (fresh, final code): typecheck 0, lint 0, web build 0, `docker compose up -d --build web` 0, browser run 35 of 35. No API code changed in this task.

### Task 14: Docs and final verification

**Objective:**
- Complete `DECISIONS.md`:
  - all seven decisions checked against the code
  - written KPIs: caching, latency targets and threats, security baseline plus pre-production list, own KPI "no stuck holds"
  - half-page scale write-up (300,000 players in 10 s, 10,000 units: what breaks first, what to change, which AWS services)
  - the proposed back-office capability
  - the AI workflow section, including one real case where Claude was wrong and how it was caught
- Finish `README.md`: what it is, two-command setup, test logins, tests, what was cut, "no scoring criteria were seen".
- Prove a clean clone runs in under 10 minutes.

**Files:**

- Modify: `DECISIONS.md`, `README.md`, `AI_LOG.md`

**Key Decisions / Notes:**

- **Claude-was-wrong example:** taken only from a real event recorded during Tasks 1–13 (commit messages, `AI_LOG.md`, review findings). Never invented. Human review and automated review are described separately.
- **Scale write-up:** what breaks first is the hot `offers` row lock and the Postgres connection count at drop opening, followed by catalog read load. Changes:
  - CloudFront static catalog
  - per-drop admission queue (SQS or a waiting room)
  - Redis pre-decrement as a gate, with PG still authoritative
  - stock sharded into N sub-rows per offer
  - RDS Proxy
  - ECS Fargate autoscaling
  - Aurora PostgreSQL
  - ElastiCache
- **Clean-clone check:** `git clone` into a temp directory, `docker compose -p dvclean up -d --build` on alternative ports via an override file (`docker-compose.clean.yml`, not committed if only for this check). Time it. Run `docker compose -p dvclean run --rm --build proof`, then tear down with `down -v`.

**Definition of Done:**

- [x] Every claim in `DECISIONS.md` that names a mechanism (constraint, lock, SQL condition, TTL, cache key) is matched to a file:line during review, and none is contradicted. An independent read-only sub-agent checked about 110 mechanism claims in decisions 1 to 7 and the pause section against the code, with file:line for each. **No contradiction in a mechanism, number, constraint, lock order or state machine.** It found one wrong cross-reference (the pause design pointed to decision 1 for the conditional `UPDATE` that is described in decision 2) and several claims stated too strongly. I confirmed the three that bore on behaviour in the source (`seed.ts` writes `sold` counters directly; the global `JsonOnlyGuard` runs before the signature guard, so a non-JSON webhook gets 415 first; the gift-mail log line also carries the error name) and corrected all of them. The sections I wrote after the audit (KPIs, scale, AI workflow) were checked by me against the code: signature, token, cookie and password handling read from source; "a test walks every `/admin` route" found at `apps/api/test/admin.int.test.ts:86`; one overstated sentence ("every SQL parameter is bound") rewritten to what a search showed (only a fixed `VIEW_SELECT` fragment is spliced into a query).
- [x] A clean clone reaches healthy services in under 10 min, timed and recorded in the README: **38 s** (21 s build with `--no-cache`, 17 s until healthy) from a fresh `git clone`, project `dvclean` on alternative ports through an override file that was never committed. Then `alice` logged in, the catalog held 150 offers, and the four proofs passed on that stack. Limits of the measurement: the base images were already local and the connection was fast, so a machine that must pull images is slower and was not measured. The stack was removed with `down -v` (no `dvclean` containers or volumes left; the dev stack and its volumes were not touched).
- [x] The full API suite, lint, typecheck and build all pass: api 71 tests in 10 files, payment-mock 8 tests. The proof suite passed 3× in a row (the 500-attempt test took 1,554, 1,034 and 3,748 ms) on the final code, and once more on the clean clone.
- [x] Verify: `npm run lint && npm run typecheck && npm run build && docker compose run --rm --build test && docker compose run --rm --build proof` (each step run as its own command, all exit 0).
- Notes: the "Claude was wrong" case in `DECISIONS.md` is the Task 7 weak race test above (found by removing `sell`, the test stayed green). Human review and automated review are separate there, and no human code review is recorded, so none is claimed. Real figures used in the written KPIs: the 500-attempt timings; the dev database shows 1,115 confirmed and 102 expired reservations, 0 active holds past expiry by more than 10 s, 0 offers where `reserved` differs from the active holds, 0 where `sold + reserved > stock` (no hold was active at that moment, so this shows nothing was left behind, not a load result). **Not measured:** catalog latency (no load test); per-request reserve latency (the proof reports burst time only); the scale write-up is reasoning from the 500-attempt burst, not a test at 300,000.
- Stale line found in this plan: the Out of Scope list says retrying a payment after a `failed` event is not built; the code and the Task 12 browser run show a retry on the same hold works. The README and `DECISIONS.md` follow the code.

### Task 15: Fix the findings of the adversarial review

Added in verify iteration 1. The owner started an adversarial review at the verify gate and then said "fix the findings" (both in `AI_LOG.md`). Two independent read-only reviewers read the code (pass 1: stock, payments, webhooks, gifts, expiry and their tests; pass 2: authorization, sessions, catalog and cache, admin, web, infra and their tests). I re-checked each finding against the code before acting on it. IDs below are the pass 1 report's.

**Objective:**
- Fix every confirmed defect, each behaviour change with a failing test first.
- Make the tests able to fail when the guard they claim to protect is gone.
- Correct the written claims the code did not back.

**Files:**

- Modify: `apps/api/src/reservations/reservations.service.ts`, `reservations/dto.ts`, `reservations/expiry.sweeper.ts`, `payments/webhook.service.ts`, the matching tests in `apps/api/test/`, `proof/test/3-webhook-idempotency.proof.test.ts` (+ `proof/src/client.ts` only if needed), `DECISIONS.md`, `README.md`, `AI_LOG.md`, this plan. Pass 2 added: `apps/api/src/catalog/dto.ts`, `admin/dto.ts`, `auth/auth.service.ts`, `main.ts`, `apps/api/test/catalog.int.test.ts`, `admin.int.test.ts`, `auth.int.test.ts`, `apps/web/nginx.conf`, `apps/web/src/api/hooks.ts`, `app/App.tsx`, `ui/theme.ts`, `ui/DateTimeRangeFilter.tsx`, `docker-compose.yml`, `.claude/skills/verify-dropvault/SKILL.md`.

**Key Decisions / Notes:**

- **F1 (limit exceeded by a webhook in flight at expiry), fix:** the limit count includes every `active` hold of the recipient whether or not its `expires_at` has passed, plus `confirmed`. The reserve path has already released every due hold it can lock, so a due hold that is still `active` is one another transaction holds a lock on (a confirmation in flight), and it must count. Alternative: make the webhook take the same advisory lock and read the time after its lock wait. Rejected: it adds blocking on the hot path and changes which late webhooks are honoured. Accepted trade-off: for the instant a sweeper transaction holds a due hold, a reserve for that recipient is refused with `LIMIT_EXCEEDED` instead of being allowed; a retry a moment later succeeds. `DECISIONS.md` now says the webhook judges lateness at the time it received the event, not at the time it finished waiting for locks.
- **F5 (`succeeded` to `failed` only blocked in the state machine):** the payment `UPDATE` carries `AND status IN ('pending','failed')`, so a regression of a final state fails closed (the transaction rolls back) instead of writing. Alternative: a trigger in a new migration. Not built: it is a schema change and the guard plus the existing state-machine test cover the path; recorded in `DECISIONS.md` as an option. The one dev-database row left behind by my own earlier mutation check is repaired.
- **F6 (one failing hold stops the sweeper), fix:** the sweeper isolates a failing hold, logs it and carries on with the next one.
- **F7 (event id reused with another body), fix:** a redelivery must carry the same `type`; otherwise 409 `EVENT_ID_REUSED`.
- **F8 (verify-mode clock can move backwards) and F12 (a gift counts toward the recipient, so a hostile player can use up their limit, and the recipient lookup reveals which usernames exist):** documented, not changed. F12 follows the brief and invariant 4; a consent step and rate limiting are listed as not built.

**Pass 2 (authorization, web, infra), each finding re-checked against the code. IDs are the pass 2 report's (F-nn):**

- **F-01 fixed (anonymous 500s):** priceMin/priceMax and the serial window had no upper bound before an `::int` cast, and strict ISO 8601 accepts ordinal and week dates and year 0000 that `new Date` or the column refuse. Now `MAX_INT4` (shared with the reservation serials) and one stricter instant format (`INSTANT_WITH_ZONE`, years from 1000). RED: the four payloads from the report gave 500 in the catalog and admin tests; the date cases were also seen failing with the old format check put back.
- **F-03 fixed (unbounded Redis key space):** `--maxmemory 128mb --maxmemory-policy allkeys-lru` in compose (live `config get` shows 134217728 and `allkeys-lru`), plus the bounds from F-01. Not load-tested.
- **F-05 fixed (claim token in the nginx log):** `/claim/` is served by its own location with `access_log off` and `rewrite ... break` (a `try_files` fallback would redirect internally and log it), and every response sends `Referrer-Policy: no-referrer` so the page's own requests do not repeat the address. Live: a made-up token left 0 log lines while a control path left 1. Browser: no request from the claim page carried a referer, and the same page with the header stripped did (2 requests), which left the control token in the log twice and the real token 0 times.
- **F-07 fixed (previous user's cache survives a 401 and a new login):** `forgetUserData` in `hooks.ts`, used by logout, the 401 handler and login. Browser: after a server-side session end and a new sign-in, none of the previous user's 115 cached offer names were on screen; without the fix they were (seen failing, then the fix restored and the web image rebuilt).
- **F-09 partly fixed:** nginx sends `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, hides its version; the api no longer sends `X-Powered-By` (both seen with `curl -I`). A content-security policy and HSTS are not built (the component library writes inline styles; HSTS needs TLS); documented.
- **F-11 fixed (timing oracle for verify-mode names):** an unknown name and an account without a usable password both verify against the dummy hash; such an account is refused whatever is sent. The test sends the dummy hash's own password and was seen failing (200) with the refusal removed. The timing itself is not asserted (a timing test would be flaky); it follows from one scrypt on every path.
- **F-12 fixed (input border contrast):** `CONTROL_LINE` `#667285` for text fields and the range trigger. Measured in Chrome on the rendered pixels: 3.82:1 on a field, 3.97:1 on the trigger (it was 1.2 to 1.4:1; WCAG 1.4.11 asks 3:1).
- **F-13 fixed in part:** a second route walk expects 401 without a session on every route outside an explicit public list (seen failing, 403 instead of 401, with the session guard removed from one controller). Not done: a CORS-refusal test and an automated claim-log test (checked by hand and in the browser instead), automated tests for `apps/web` (already stated in the README), and the proof harness `afterAll` that can mask a failed admin login.
- **F-02, F-04, F-06, F-08, F-10 not changed, documented in `DECISIONS.md`:** F-02 (login rate limit and scrypt thread-pool starvation) is a new subsystem and is in the not-built list with the thread-pool and `trust proxy` details; F-04 (a gift uses up the recipient's limit, recipient lookup reveals usernames) follows the brief and CLAUDE.md invariant 4, and the reviewer's suggestion (count a gift toward the buyer until claimed) contradicts that invariant, so it is for the owner to decide; F-06 (sessions never purged) and F-10 (api image carries dev dependencies, Redis without a password, the webhook secret file is world-readable inside a shared volume that the mock must read, `.dockerignore` lacks `.env*`) are housekeeping with no correctness effect today; F-08 (`VERIFY_MODE` and the mock on in compose) is the owner's earlier choice recorded in `AI_LOG.md`, and `DECISIONS.md` now says a deployment must not copy it.
- **Claims corrected:** C-1 (the token is not in a log: now true and described), C-2 (player names `pf1-` and so on), C-3 (`/admin/test/*` answers 404 when `VERIFY_MODE` is off), C-4 (casts versus overflow; the date format), C-5 (`[3a]`/`[3b]` in README and the verify skill).

**Definition of Done:**

- [x] F2: a serial outside the 32-bit range (3,000,000,000 and 1e21) is a 400, with tests that failed before the fix (500).
- [x] F1: a test holds the due hold's row lock from a second connection, reserves for the same recipient and is refused with `LIMIT_EXCEEDED`; it failed before the fix (201) and passes after it. (The mutation of removing `'active'`-when-due from the count was proven in the previous window, restored byte for byte.)
- [x] F3: a test buys the full limit through a webhook and is refused on the next reserve; it fails with `'confirmed'` removed from the count (mutation seen, restored).
- [x] F4: both race outcomes (sweeper first gives a refund flag, webhook first gives an order) are proven deterministically, and the 50-race test says it asserts consistency, not a split.
- [x] F5, F6, F7: guards in place with tests (F6 and F7 failed first); F5 is covered by the late-failed-after-succeeded tests and a mutation check (two orders under a `failed` payment without the clause, none with it). The dev-database row it had left (payment `4a9964cc-...`, `failed` with an order) is repaired with a guarded single-row UPDATE; the new third own-KPI query now returns 0.
- [x] F9: proof 3 gains `[3b]`, three copies of one success sent at the same moment (exactly 1 order, `sold=1 reserved=0`); it ran 3 times in a row. F10: the `.every` assertions are exact lists. F11: one mixed-traffic test (20 holders paying, 6 sweepers and 20 newcomers on one offer at the expiry instant), seen failing with the `sell` call removed (`reserved` 34 against 20 active holds) and restored byte for byte.
- [x] Written claims corrected (`DECISIONS.md`, `README.md`, the verify skill), with a new own-KPI query for orders whose payment is not `succeeded`; its numbers were re-run on the dev database after the proofs (0, 0, 0, and 0 offers over stock).
- [x] Pass 2 findings checked one by one: see the list above (fixed with a test or a measured check, or recorded with the reason it was not).
- [x] Full re-verification on the fixed code: typecheck 0, lint 0, build 0, api 77 tests in 10 files and payment-mock 8 tests, proofs 3 times in a row (all four proofs each time, proof 3 now `[3a]` and `[3b]`), browser drivers 138 of 138 plus the targeted pass 2 checks (9 of 9), and the changes review of this diff (`changes-review` sub-agent, agent mode, staged `git diff HEAD`, 24 files): compliance high, quality high, goal achieved, 9 of 10 truths verified, no must-fix or should-fix finding; the one open truth and the one suggestion were this same line, which the fresh runs above close.

### Task 16: Seed loads its history through InventoryService (invariant 3)

Added in verify iteration 2. After Task 15 the owner was asked at the verify gate and chose "Fix the seed deviation" (in `AI_LOG.md`). The deviation is the one in the `SHORTCUT:` comment of `apps/api/src/db/seed.ts`: the seed bulk-loads the `sold` counters of 150 offers directly, so a file outside `apps/api/src/inventory` writes a stock counter (CLAUDE.md invariant 3).

**Objective:** no file outside the inventory module writes `offers.sold`, `offers.reserved` or `units`, the seed included, and a test fails if one does.

**Approach:** the seed inserts every offer with `sold = 0`, inserts each historical reservation as `confirmed` (with its payment, event, order and receipt, as now), creates the serials of numbered offers with `InventoryService.createStock`, and then for each sale calls the same `holdPooled` / `holdSerials` and `sell` that live traffic uses, passing the sale's own held and confirmed times as `now`. The history can therefore only contain states the inventory code can produce, and the database checks still back it up.
**Alternative considered:** a bulk `loadHistory` method inside `InventoryService` (a handful of statements instead of about 1,700). Rejected: it is a second way to move the counters that no request ever runs, and only the seed would call it. **Accepted trade-off:** about 1,700 more round trips in every seed (measured below), which every integration test file pays once in its setup.

**Files:**

- Modify: `apps/api/src/db/seed.ts`, `apps/api/src/inventory/inventory.service.ts` (`createStock` takes anything with a `query` method, so a test can pass a pool), `apps/api/test/schema.int.test.ts`, `apps/api/test/support/world.ts` and `apps/api/test/reservations.int.test.ts` (their offer fixtures call `createStock`), `DECISIONS.md`, `AI_LOG.md`, this plan.
- Create: `apps/api/test/inventory-boundary.test.ts` (a source scan, no database).
- Delete: `apps/api/src/inventory/create-stock.ts` (`insertUnits`). The seed was its only production caller and the two test fixtures always passed `soldReservationId: null`, which is what `createStock` does, so it would have been test-only code inside the inventory module.

**Definition of Done:**

- [x] RED: `inventory-boundary.test.ts` failed on the old seed with exactly one offender, `db/seed.ts: a column list entry for sold or reserved`.
- [x] GREEN: the boundary test and `schema.int.test.ts` (5 of 5) pass on the new seed. The consistency test gained two assertions: no offer has `reserved <> 0` and no unit is `reserved` after seeding. A third planned assertion (sold serials equal `sold`) was dropped as redundant: `sell` already throws when a numbered hold's serial count is wrong, and the existing `wrongSales` check catches a missing sale.
- [x] The boundary test was seen failing with a throwaway file that wrote stock in all four ways it knows (4 offenders named); the file was deleted.
- [x] The new assertions were seen failing with the replay holding the first pooled sale a second time (`expected 1 to be 0`, the seed itself still ran); `seed.ts` was restored and `cmp` reports it identical.
- [x] `DECISIONS.md` (decision 1 and decision 2 lines about the seed) and the `SHORTCUT:` marker are corrected in the same change.
- [x] Typecheck 0 and lint 0 (all workspaces), the full suite on real PostgreSQL (api 78 tests in 11 files, payment mock 8), the api image rebuilt (compose build exit 0), and the proofs pass (6 tests, `[3a]` and `[3b]` included; once, not three times, since the seed is the only runtime-relevant change and the proofs create their own offers).
- [x] The compiled entry point `node dist/db/seed.js` on a scratch database inside the project's db container (created, migrated, seeded, dropped): 1.1 s wall-clock including container exec and 7 password hashes; 150 offers, stock 86,480, 477 orders, 1,190 units sold across offers, 1,858 serials (290 sold, 0 reserved, 1,568 free). The dev database's seeded offers show the same figures except 2 orders and 4 units that browser runs bought later (checked with a query for orders whose payment has no `evt_seed_` event).
- [x] Changes review of this diff (`changes-review` sub-agent, agent mode, staged `git diff HEAD`, 10 files): compliance high, quality high, goal achieved, 7 of 7 truths verified, no must-fix or should-fix finding. Its one suggestion (the boundary test is a text-pattern scan, not an AST check) is the limit `DECISIONS.md` already states; no action.

## E2E Results

Fresh run in the verify phase on the rebuilt dev stack (web bundle `index-D6cddwlq.js`, api and payment mock recreated from the committed code, `/admin/payments` answering 200 / 403 / 401 for admin / player / anonymous). Browser: headless system Chrome driven by playwright-core (tiers 1 and 2 of the browser chain were unavailable: no Chrome extension, and the DevTools MCP profile is held by a Chrome this session does not own, which was left alone). Every UI result is compared with the API, the mail catcher or a QR decode, not with the page alone.

| Scenario | Priority | Result | Fix Attempts | Notes |
|----------|----------|--------|--------------|-------|
| TS-001 Catalog filters with the date-time range control | High | PASS | 0 | 34 of 34 checks (the 401s logged are the pre-login `/auth/me` and a deliberate wrong password) |
| TS-002 Pooled purchase confirmed by webhook, receipt QR | Critical | PASS | 0 | part of 69 of 69 |
| TS-003 Numbered stock with the keyboard serial picker | Critical | PASS | 0 | part of 69 of 69; keyboard only |
| TS-004 Upcoming drop cannot be reserved before it opens | High | PASS | 0 | part of 69 of 69; a direct POST gets 409 `DROP_NOT_OPEN` |
| TS-005 Failed and slow payments | High | PASS | 0 | part of 69 of 69; the retry on the same hold is checked |
| TS-006 Gift with a one-time claim link | High | PASS | 0 | part of 69 of 69 (the 404 for another player and 410 for a second open are the intended answers) |
| TS-007 Back office, role protection and live stock | Critical | PASS | 0 | 35 of 35; live stock shown within about 2 s with no reload |

Design Notes: `impeccable` is not installed, so the design-quality detector was skipped.

## Verification Report

**Automated checks (fresh, on the final code):** typecheck 0, lint 0, build 0, api 71 tests in 10 files and payment-mock 8 tests all passing, proof suite passing again after the last change (and three runs in a row before it). Browser: 138 of 138 checks across TS-001 to TS-007.

**Iteration 2 (after the owner's adversarial review and "fix the findings"; Task 15):** typecheck 0, lint 0, build 0; api 77 tests in 10 files and payment-mock 8 tests passing; the proof suite 3 times in a row (all four proofs each time, with proof 3 as `[3a]` and `[3b]`); browser drivers 138 of 138 (34 + 69 + 35) plus 9 targeted checks for the web and nginx fixes, including a control that fails when the guard is removed; the own-KPI queries on the dev database return 0, 0, 0 and 0 offers over stock. The stack was rebuilt from the final code (`docker compose up -d --build`). Changes review of the staged diff (24 files): compliance high, quality high, goal achieved, no must-fix or should-fix finding. **Not verified in this iteration:** anything under load (no load test was run), the login flood and Redis key growth from pass 2 (reasoned, not run), and the timing of the login path (no timing test; one scrypt on every path follows from the code).

**Iteration 2, Task 16 (the owner chose "Fix the seed deviation" at the gate):** the seed no longer writes stock counters or units; it replays its 477 historical purchases through `InventoryService`. Typecheck 0, lint 0; api 78 tests in 11 files and payment-mock 8 tests passing on real PostgreSQL; the api image rebuilt; the proof suite once (6 tests, `ALL PROOFS PASSED`); the compiled `node dist/db/seed.js` on a scratch database (dropped afterwards) took 1.1 s and gave 150 offers, 477 orders, 1,858 serials (290 sold, 0 reserved), the same as the dev catalog apart from 2 later browser orders; the dev database's four own-KPI queries still return 0. Changes review: compliance high, quality high, goal achieved, no must-fix or should-fix. **Not re-run for this task:** the browser drivers and the web build (nothing under `apps/web` changed), and the proofs three times in a row (run once). The owner approved at the verify gate after this iteration (`AI_LOG.md`); the gift-limit abuse path (F-04) and `VERIFY_MODE` in compose (F-08) stay documented in `DECISIONS.md` as known and accepted.

**Post-verification requirements audit (the owner sent "Test against requirements", then "Fix the findings"):** a read-only audit of the running stack against the brief found two defects; both are fixed. (1) JSON `null` for `quantity`, `serials` or `recipient` in `POST /offers/:id/reservations` returned `500 INTERNAL_ERROR`: the DTO used `@IsOptional()`, which skips validation for `null`, while the service tests `=== undefined`. No stock was affected (the probe drops had 0 holds and 0 reserved) and the response body leaked nothing. Fix: `reservations/dto.ts` validates unless the key is absent (`ValidateIf(value !== undefined)`); five rows were added to the existing malformed-requests test and seen failing first (`expected [ 500, 'INTERNAL_ERROR' ] to deeply equal [ 400, 'VALIDATION_ERROR' ]`); all 16 null-body variants now return 400 on the live api. (2) `README.md` said a 14-task plan and 71 tests in 10 files, and `DECISIONS.md` said 15 tasks and listed one owner message; they now say 16 tasks, 78 tests in 11 files and the messages recorded in `AI_LOG.md`. Evidence after the fix: lint 0, typecheck 0, build 0; api 78 tests in 11 files and payment-mock 8 tests passing; the api image rebuilt and restarted; the black-box audit script 52 of 52 (it was 50 of 52 before, one of the two being the null body and the other my own script reusing a player prefix); the proof suite 3 times in a row on the final code; the purchase-flow browser driver 69 of 69. **Not verified:** setup time from a clean machine (the audit's clean-clone build was served from the layer cache), the public GitHub repository (no remote is configured), and the catalog and back-office browser drivers after the fix (nothing under `apps/web` changed; they passed 34 of 34 and 35 of 35 just before it).

**Changes review of iteration 1 (`changes-review` sub-agent, agent mode, committed range `9e05208..HEAD`, 170 files):** compliance high, quality high, goal achieved, 13 of 16 truths verified, 3 uncertain. One finding, `should_fix`: `seed.ts` writes `sold` counters and sold units directly, outside `InventoryService`, which CLAUDE.md invariant 3 forbids ("no other file changes stock counters or unit status"). **Disposition: confirmed as a real deviation, not fixed in code, flagged for the owner.** The seed bulk-loads about a thousand historical purchase rows in set-based inserts; routing it through `InventoryService` means rewriting it as per-order hold-and-sell calls at past timestamps, which changes inventory write semantics that CLAUDE.md says to confirm with the owner first. What I did instead: the exception is stated openly in `DECISIONS.md` (decisions 1 and 2) and now also in the code as a `SHORTCUT:` marker on `buildRows` naming the ceiling and the trigger (comment only, no behaviour change). The unsafe case is bounded: the seed runs once before any request, and `offers_counters_check` and `units_holder_check` validate every inserted row. The owner's choices are to accept the exception and add a named seed exception to CLAUDE.md (an owner file, not edited here), or to have the seed refactored through `InventoryService`.

**Plan compliance (own audit):** every task's files exist and are non-stub; the one planned file not created is `RequireAdmin.tsx` (documented deviation, `RequireAuth role="admin"` is reused). There is no `## Goal Verification` section in this plan, so the goal check is the Summary goal and each task's Definition of Done, all ticked with evidence. Risk mitigations evidenced: pool max 20 and its decision (`db/pool.ts`), one lock order with concurrent tests, the clock offset only under `VERIFY_MODE` and reset in proof 4's `afterAll`, the MUI X Pro ban in `eslint.config.mjs`, the Claude-was-wrong case cited, and the DECISIONS claims re-checked by an independent audit. Shortcut markers in the code (all name a ceiling and a trigger): `payment-mock/src/store.ts`, `purchases.service.ts` (no paging), `expiry.sweeper.ts` (one transaction per hold), `admin.service.ts` (no paging), `gifts/mailer.ts` (plain SMTP), `gifts.service.ts` (mail sent once), and the new one on the seed.

**Plan drift found:** the Assumptions section says the seeded players are `player1` to `player6`; they are `alice`, `bob`, `carol`, `dave`, `erin`, `frank` (the README lists them correctly). The Out of Scope list still says a payment cannot be retried after a `failed` event; it can.

**Not Verified:**

| Not Verified | Reason |
|---|---|
| Catalog latency, per-request reserve latency, and anything at 300,000 players | No load test was run; the proof reports burst time only (DECISIONS.md says so) |
| Files the changes review did not read: `catalog/**`, `admin.service.ts`, `clock/**`, `payment-mock/**`, `apps/web/**`, compose secrets handling, the test files | Review tool budget; covered instead by the independent DECISIONS audit (about 110 claims), the mutation checks recorded per task and the browser runs, not by a second line-by-line review |
| Human code review | None recorded; the owner reviews live |
| Real-time 7 minute expiry | Seen only with the controlled test clock (proof 4 and the browser run) |
| A cold clean-machine start that has to pull images | Base images were already local; the 38 s figure is the build and start only |
| Design-quality detector | `impeccable` not installed |
| Plan registration as COMPLETE with the Pilot CLI | The harness refused the command in this session; the plan header carries `Status: COMPLETE` |
