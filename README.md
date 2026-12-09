# DropVault

A limited-drop store for in-game offers: pooled and numbered stock, short reservations,
purchases confirmed only by a signed payment-provider webhook, gifts with a one-time claim
link, and a role-protected back office. Built for the AC11 candidate brief with Claude Code.

Stack: React + TypeScript (Vite, MUI), NestJS + TypeScript, PostgreSQL, Redis, a fake payment
provider (`apps/payment-mock`), Mailpit as the local mail catcher.

> Work in progress: this file is completed in the last task of the plan
> (`docs/plans/2026-12-09-dropvault-build.md`).

## Run

Needs Docker with Compose v2.

```bash
docker compose up -d --build
```

| Service | URL |
|---|---|
| Web | http://127.0.0.1:8180 |
| API | http://127.0.0.1:4200 (`/health`) |
| Payment mock | http://127.0.0.1:4300 (`/health`) |
| Mailpit (gift emails) | http://127.0.0.1:58025 |
| PostgreSQL | 127.0.0.1:55433 |
| Redis | 127.0.0.1:56379 |

All ports are bound to 127.0.0.1. Secrets (database password, webhook secret) are generated
into the `dv-secrets` Docker volume on first start; nothing secret is in this repository.
`docker compose down -v` removes the volumes, including the secrets and the database, together.

On the first start the api applies the database migrations and seeds demo data (3 games, 150
offers in every drop state, both stock types); on later starts both steps are skipped.

## Configuration switches

| Variable | Default | Effect |
|---|---|---|
| `VERIFY_MODE` | off in code, `true` in `docker-compose.yml` | Turns on the admin-only `/admin/test/*` hooks the proof tests use (bulk test players, a shared clock offset). Off, those routes return 404 and business time is plain system time. |
| `COOKIE_SECURE` | off | Adds the `Secure` flag to the session cookie. Set it to `true` when the api sits behind TLS. |
| `REDIS_URL` | unset in code, set in `docker-compose.yml` | Redis for the catalog cache (static offer fields only, 60 s). Unset or unreachable, the catalog reads PostgreSQL and stays correct. |
| `RESERVATION_TTL_SECONDS` | `420` | How long a reservation holds stock (7 minutes). Whole seconds, at least 1. Fixed when the hold is made; never extended. |
| `SWEEP_INTERVAL_MS` | `5000` | How often each api instance releases due holds. `0` turns the timer off; due holds are still released when a reserve or a read touches them. |

## Test logins

Local demo accounts, created by the seed. The passwords are set in `docker-compose.yml`
(`SEED_PLAYER_PASSWORD`, `SEED_ADMIN_PASSWORD`).

| Role | Username | Password |
|---|---|---|
| Player | `alice`, `bob`, `carol`, `dave`, `erin`, `frank` | `player-demo-2026` |
| Admin (back office) | `admin` | `admin-demo-2026` |

The seed also creates "Demo drop A (pooled)" and "Demo drop B (numbered)". To make them open 5
and 20 minutes from now (only the drop window changes, never stock):

```bash
docker compose exec api node dist/db/demo-drops.js
```

## Tests

```bash
docker compose run --rm --build test    # API and payment-mock suites against a test database
docker compose run --rm --build proof   # the four proof tests against the running stack
```
