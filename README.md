# DropVault

A limited-drop store for in-game offers. Stock is pooled or numbered (every unit has a serial), a short
reservation holds units while the player pays, and a purchase is confirmed only by a signed webhook from the
payment provider, never by the browser redirect. A drop can be bought as a gift for another player, who gets a
one-time claim link by mail, and a role-protected back office creates drops and shows live stock and payments.
PostgreSQL is the source of truth for stock: the proof tests send 500 parallel buyers at 50 units and end with
exactly 50 purchases. Built for the AC11 candidate brief with Claude Code.

**Stack:** React + TypeScript (Vite, MUI) · NestJS + TypeScript · PostgreSQL · Redis · a fake payment provider ·
Mailpit as the local mail catcher.

## Run

Needs Docker with Compose v2. From the repository root:

```bash
docker compose up -d --build
```

The first start builds the images, applies the database migrations and seeds demo data (3 games, 150 offers in
every drop state, both stock types). The stack is ready when `docker compose ps` shows every service healthy.
Then open the web app.

| What | URL |
|---|---|
| Web app | http://127.0.0.1:8180 |
| API | http://127.0.0.1:4200 (`/health`) |
| Payment mock (the pay page opens from checkout) | http://127.0.0.1:4300 |
| Mailpit (gift emails) | http://127.0.0.1:58025 |

All ports are bound to 127.0.0.1. Secrets (database password, webhook secret) are generated into a Docker volume
on first start; nothing secret is in this repository. `docker compose down -v` removes the volumes, the secrets
and the database together.

## Test logins

Local demo accounts created by the seed (the passwords are set in `docker-compose.yml`).

| Role | Username | Password |
|---|---|---|
| Player | `alice`, `bob`, `carol`, `dave`, `erin`, `frank` | `player-demo-2026` |
| Admin (back office) | `admin` | `admin-demo-2026` |

## Try it

- **Buy:** sign in as `alice`, open a live drop, choose a quantity (or serials on a numbered drop), **Reserve**,
  then **Pay**. On the pay page choose **Succeed**, **Fail** or **Succeed slowly**; the purchase is confirmed when
  the webhook arrives, and the order shows in My purchases with a receipt QR.
- **Gift:** put another player's username (for example `bob`) in "Gift to player" before reserving. After the
  payment is confirmed, the claim link is in Mailpit under `bob@players.dropvault.test`; open it signed in as `bob`.
- **Back office:** sign in as `admin` for "Drops" (create a drop, watch live stock) and "Orders and payments"
  (every payment with its webhook history).

## Check it

```bash
docker compose run --rm --build proof   # the four proof tests against the running stack
```

The stack has to be up. It prints one line per proof with the stock numbers and `ALL PROOFS PASSED` when all four
hold: 500 parallel buyers on 50 units, one winner per serial and a per-player limit under 20 parallel requests,
a webhook delivered three times plus a late failure, and an unpaid hold that expires with a controlled clock.
The API and payment-mock suites run with `docker compose run --rm --build test`. Test commands, configuration
switches and the payment mock are in the full guide.

## What was cut

Cut from the bottom of the brief's three levels, nothing from "must work":

- **Optional extras, none built:** live push of stock to players, a stock meter, manual refunds, a waiting room,
  and the back-office and player extras the brief lists.
- **Proposed, not built:** pausing and resuming a live drop (the design is in `DECISIONS.md`).
- **Inside the required scope, not built:** editing or deleting a drop after creation, paging in the API for the
  drops list and My purchases, and a refund for a payment that arrives after its hold expired (it is recorded as
  `refund_required`; the mock provider has no refund and nothing claims one happened).
- **Written, not built, as pre-production work:** rate limiting, bot protection at the opening and deeper input
  validation (`DECISIONS.md`, "Security baseline").

The complete list is in the full guide under "What was cut".

## Read next

- [`docs/README-full.md`](docs/README-full.md): the full guide (time to first run, configuration switches,
  payment mock, gifts and receipts, every screen, back-office routes, tests, what was cut).
- [`DECISIONS.md`](DECISIONS.md): the seven decisions, the written KPIs, the scale write-up and the AI workflow.
- [`AI_LOG.md`](AI_LOG.md): the owner's prompts to Claude, word for word.
- [`CLAUDE.md`](CLAUDE.md): how Claude was directed (scope, invariants, testing and git rules).
- [`docs/plans/2026-12-09-dropvault-build.md`](docs/plans/2026-12-09-dropvault-build.md): the 16-task plan with the
  evidence for each task.

## Layout

| Path | What |
|---|---|
| `apps/api` | NestJS API: catalog, reservations, payments and webhooks, gifts, back office, the inventory module |
| `apps/payment-mock` | Fake payment provider with a pay page and a webhook sender |
| `apps/web` | React web app with its own component layer |
| `proof` | The four black-box proof tests |
| `.claude/skills/verify-dropvault` | Claude Code skill that runs the proofs and prints the stock numbers |
