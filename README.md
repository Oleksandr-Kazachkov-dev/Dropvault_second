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

## Tests

```bash
docker compose run --rm --build test    # API and payment-mock suites against a test database
docker compose run --rm --build proof   # the four proof tests against the running stack
```
