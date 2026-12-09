# DropVault: full guide

This is the full guide. The short overview is [README.md](../README.md); file paths below are relative to the
repository root.

A limited-drop store for in-game offers: pooled and numbered stock, short reservations,
purchases confirmed only by a signed payment-provider webhook, gifts with a one-time claim
link, and a role-protected back office. Built for the AC11 candidate brief with Claude Code.

Stack: React + TypeScript (Vite, MUI), NestJS + TypeScript, PostgreSQL, Redis, a fake payment
provider (`apps/payment-mock`), Mailpit as the local mail catcher.

Read next: `DECISIONS.md` (the seven decisions, the written KPIs, the scale write-up, the AI workflow),
`AI_LOG.md` (the owner's prompts, word for word), `CLAUDE.md` (how Claude was directed) and
`docs/plans/2026-12-09-dropvault-build.md` (the 16-task plan with the evidence for each task).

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

**Time to first run.** Measured on a fresh `git clone` of the committed repository with the Docker layer cache
bypassed (`docker compose build --no-cache`, so every `npm ci` and build step ran again): 21 s to build and 17 s
until every service reported healthy, **38 s in total**. After that the seeded player `alice` could log in, the
catalog held the 150 seeded offers, and the four proof tests passed against that clean stack. The base images
(node, postgres, redis, mailpit, nginx) were already on the machine and the connection was fast (275 packages
downloaded in 5 s), so a machine that has to pull them first, or a slower connection, takes longer; that case was
not measured.

## Configuration switches

| Variable | Default | Effect |
|---|---|---|
| `VERIFY_MODE` | off in code, `true` in `docker-compose.yml` | Turns on the admin-only `/admin/test/*` hooks the proof tests use (bulk test players, a shared clock offset). Off, those routes return 404 and business time is plain system time. While the shared clock is moved forward, a hold made at that time lasts longer in real time once the clock is put back (the proof that moves it puts it back); leave this off in production. |
| `COOKIE_SECURE` | off | Adds the `Secure` flag to the session cookie. Set it to `true` when the api sits behind TLS. |
| `REDIS_URL` | unset in code, set in `docker-compose.yml` | Redis for the catalog cache (static offer fields only, 60 s). Unset or unreachable, the catalog reads PostgreSQL and stays correct. |
| `RESERVATION_TTL_SECONDS` | `420` | How long a reservation holds stock (7 minutes). Whole seconds, at least 1. Fixed when the hold is made; never extended (the one exception is the `VERIFY_MODE` clock offset above). |
| `SWEEP_INTERVAL_MS` | `5000` | How often each api instance releases due holds. `0` turns the timer off; due holds are still released when a reserve or a read touches them. |
| `WEBHOOK_SECRET_FILE` | unset in code, set in `docker-compose.yml` | File holding the webhook signing secret (shared with the payment mock). Unset, every webhook is refused with 401. |
| `PAYMENT_PROVIDER_URL` | unset in code, set in `docker-compose.yml` | Where the api registers payments (the payment mock). Unset or unreachable, checkout answers 502 and the hold keeps running. |
| `WEB_PUBLIC_URL` | unset in code, set in `docker-compose.yml` | Public address of the web app; the provider sends the buyer back to `<WEB_PUBLIC_URL>/checkout/return?payment=<id>`, and gift mails link to `<WEB_PUBLIC_URL>/claim/<token>`. |
| `GIFT_CLAIM_TTL_HOURS` | `72` | How long a gift claim link works after the purchase is confirmed. Whole hours, at least 1. |
| `SMTP_HOST` / `SMTP_PORT` | unset in code (port `1025`), set to Mailpit in `docker-compose.yml` | Mail server for gift links. Plain SMTP with no login, for the local mail catcher only. Unset, no mail is sent and the gift still shows in My purchases. |

## Payment mock

`apps/payment-mock` (http://127.0.0.1:4300) stands in for the payment provider. The api registers a payment
with it (`POST /payments`) and sends the buyer to its pay page, where **Succeed**, **Fail** and **Succeed
slowly** (15 s) send a signed webhook to the api; two switches repeat the result 3 times (same event id) or
send a failed event after the success. The buyer is redirected back to the shop at once; the redirect never
confirms anything, only the webhook does.

- **Signature:** header `DropVault-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`. The secret is read from `WEBHOOK_SECRET_FILE` (generated by the stack, never in the repo).
- **Retries:** a non-2xx answer is retried 3 times after 1, 2 and 4 seconds, with the same event.
- **Control routes** (`POST /control/payments/:id/deliver`, only when `VERIFY_MODE=true`): send chosen events for a registered payment, each with `repeat` (1-10) and `delayMs` (up to 60000), optionally `parallel`. Events go out in the order of their delays, so a late success can arrive after a failed. The proof tests and demos use this; the api still verifies and validates every event.
- **Limit:** payments are kept in memory, so restarting the mock forgets pending payments.

What the api does with those events is written in `DECISIONS.md` (decisions 4 and 5): the signature is
checked before anything else, each event id is applied once however often it is delivered, `succeeded` and
`refund_required` are final, and a success that arrives after the hold expired creates no order and moves no
stock. The mock has no refund operation, so a late payment is only marked `refund_required`; nothing returns the
money.

## Gifts, receipts and My purchases

A purchase made for another player (their username in `recipient` when reserving) is a gift. When the payment
is confirmed, the recipient gets a claim link by mail (read it in Mailpit at http://127.0.0.1:58025; the
address is `<username>@players.dropvault.test`) and the gift is already listed in their My purchases
(`GET /me/purchases`, shown as `giftFrom`; the buyer sees `giftTo`).

- **Claim link:** `<WEB_PUBLIC_URL>/claim/<token>`, opened by the signed-in recipient, calls `POST /gifts/claim`.
  It works once and stops working 72 hours after the purchase (`GIFT_CLAIM_TTL_HOURS`). Anyone else, including
  the buyer, gets 404; a second claim or an expired link gets 410.
- **Receipts:** every confirmed order has a receipt with a random 22-character ID (`GET /receipts/:id`). Only the
  buyer and the recipient can open it; everyone else gets 404.
- **A late payment** (the success arrived after the hold expired, see `DECISIONS.md` decision 5) appears in the
  buyer's `GET /me/purchases` as `refund_required`, with no order and no receipt.
- **Mail is best effort:** it is sent once after the order is saved and is not retried. If it fails, the gift
  is still in the recipient's My purchases and the failure is logged without the token.

## Web app

`apps/web` (React, TypeScript, Vite; served by nginx at http://127.0.0.1:8180, which also proxies `/api/*` to the
api so the session cookie stays same-origin). Every page except `/login` needs a session: a signed-out visit goes
to `/login?next=<page>` and comes back after signing in (only same-site `next` values are followed), and a 401 from
any call sends the player back there.

- **Catalog (`/`):** search by name (300 ms debounce), game multi-select, category, state, price range and an opening-time range, all combinable, with 12 cards per page. The filters live in the URL under the API's own names (`q`, `games`, `category`, `state`, `priceMin`, `priceMax` in cents, `opensFrom`, `opensTo`, `page`), so a filtered view can be bookmarked or shared, and "Clear filters" empties the query. Cards show the server-computed state, stock left and a countdown: upcoming cards count down to the opening, live ones to the end. Countdowns follow the server's clock (the offset is measured when each response arrives), and the catalog re-reads itself every 15 s and when a countdown reaches zero.
- **Opening-time control:** one popover with a single calendar for both days (click a first day, a later day ends the range, an earlier day starts over) and the from and to times beside it, and a live preview of the range. It works with the keyboard (Tab into the calendar, arrows and Enter on days, Tab to the time lists, Enter on Apply). The field reads `<date time> -> <date time>` in the browser's time zone; the URL carries UTC instants.
- **Offer page (`/offers/:id`, linked from every catalog card):** the drop's state, stock, limit and a countdown to the opening or the end, then the reserve form. Pooled stock takes a quantity; numbered stock takes either exact serials or "Any available" with a quantity. An optional "Gift to player" field takes the recipient's username. The form is disabled until the drop is live (the server refuses early requests anyway), shows the server's message when a request is refused, and sends one request however fast Reserve is clicked. The most units selectable is the smaller of 10, what is left, and the per-player limit minus what the player already holds or owns (a gift is capped by the full limit, because it counts toward the recipient).
- **Serial picker:** a grid of 20 serials per row, 500 per window. Tab enters it, arrows move, Home and End jump to the first and last serial of the window, Space or Enter selects, PageUp and PageDown change the window. Each cell says what it is in its label (`Serial 7, reserved by you`) and in its look (fill, border style), never in colour alone: free, selected, reserved by you, reserved by someone else, sold. Taken serials cannot be selected, and serials someone takes while you look drop out of your selection.
- **Hold panel:** each hold the player has on the drop, with the server-aligned time left and Pay. Pay starts the payment and sends the browser to the payment mock. If the time runs out, the panel says "Hold expired - units returned to stock" and Pay is gone; it follows the hold's own record on the server, so it also reports a hold that expired between two refreshes, or one paid in another tab.
- **Payment return (`/checkout/return?payment=<id>`):** asks the server for the payment's status every 1.5 s until it is final and shows only what the server says: waiting, Confirmed, Payment failed, or "arrived after the hold expired" (no order, recorded as needing a refund; nothing is refunded automatically). The address bar never decides the outcome.
- **My purchases (`/purchases`, players only):** a table of confirmed orders: bought for yourself, received as gifts ("Gift from ..."), and gifts you sent ("Gift to ..."). Each row with a receipt opens a dialog with the receipt id and a QR code that encodes that id.
- **Gift claim (`/claim/:token`):** needs a session as the recipient. The first visit claims the gift and shows it with its receipt QR; opening it again shows "This link was already used", as another player it shows "Gift not found", and after the link expires "This link has expired".
- **Back-office screens (admin role only):** the navigation shows "Drops" and "Orders and payments" only to an admin, and a player who opens `/admin` or `/admin/payments` by address gets "No access" with a button back to the catalog; the server refuses every `/admin` call for a player with 403 whatever the page does.
  - **Drops (`/admin`):** a table of every drop with its state, stock type, total, available, reserved, sold, per-player limit and times, filtered by state and paged 20 to a page. It re-reads every 2 s while any listed drop is live or sold out (so a player's reservation shows in the counters within about 2 s without a reload), every 15 s when the list holds only upcoming drops (so a drop turns Live by itself at its opening), and not at all for ended drops or once you leave the page. "Create drop" opens a form with game, category, name, price in dollars (stored in cents), per-player limit, pooled or numbered stock, quantity, and an opening and an end time each picked in one date-time field (24-hour, typed or from the calendar, in the browser's time zone). The form checks what it can and shows the server's own refusal under the field it names.
  - **Orders and payments (`/admin/payments`):** the newest payments (the API returns at most 200, and the page says so when it reaches that), 20 to a page, filtered by status: player (and "Gift for ..." when it is a gift), drop, quantity and serials, time, amount and status, with the webhook history of each payment in a collapsible row (event id, type, how many times it was delivered, outcome, first and last received). A payment that arrived after its hold expired shows "Refund required" in words and a tinted row. It refreshes every 5 s and keeps an opened history open.
- **Component layer:** pages import UI only from `apps/web/src/ui` (own theme, buttons, fields, state badge, countdown, status views, the range control, the date-time field, the serial picker, dialog, table, collapsible section, receipt QR), built on MUI. ESLint fails any `@mui/*` or `@emotion/*` import outside `src/ui`, and bans `@mui/x-date-pickers-pro` (paid licence) everywhere; only the MIT date pickers are used.
- **Games list:** `GET /games` (public) returns `[{id, slug, name}]` ordered by name; it feeds the game filter.
- **Limits:** the JS bundle is one chunk of about 900 kB (280 kB gzipped), not code-split. Calendar day cells and the combobox arrow keep the picker library's own size (36 px and 28 px), below the 44 px used for buttons, fields, pagination and serial cells. `GET /me/purchases` is not paged, so an account with hundreds of orders (the proof runs create many) gets one long table. After a failed payment the hold stays active until it expires and the player can pay again from the drop page (the failure page does not link straight back to the drop, because the payment status carries no offer id). The admin drops list is not paged by the API (the page pages it in the browser), and older payments than the newest 200 cannot be seen in the back office.

## Back office

All `/admin/*` routes need a session of the `admin` role; anonymous callers get 401 and players get 403
(a test walks every `/admin` route the app defines, so a new one cannot be left open), except the four
`/admin/test/*` hooks, which answer 404 to everyone while `VERIFY_MODE` is off. A second test walks every route
outside the short public list (health, games, offers, login, logout) and expects 401 without a session. Log in as
`admin` (see Test logins).

| Route | Does |
|---|---|
| `POST /admin/drops` | Creates a drop: `gameId`, `name`, `category`, `priceCents`, `stockType` (`pooled` or `numbered`), `quantity`, `opensAt`, `endsAt` (for example `2026-12-10T10:00:00Z`: the extended ISO 8601 form with a time zone), `perPlayerLimit`. A numbered drop gets serials `1..quantity`. The catalog shows it at once. Limits: price 1 to 1,000,000 cents, quantity 1 to 100,000 (pooled) or 10,000 (numbered), per-player limit 1 to 100, name 3 to 80 characters, `endsAt` after `opensAt`. Anything else is `400 VALIDATION_ERROR` naming the field. |
| `GET /admin/drops?state=` | Every drop with live counters and the server-computed state (`upcoming`, `live`, `sold_out`, `ended`), newest opening first. No paging. |
| `GET /admin/drops/:id/stock` | `{stock, available, reserved, sold, state, serverNow}` for one drop, straight from PostgreSQL, for polling. |
| `GET /admin/payments?offerId=&status=` | The 200 newest payments with player, recipient, quantity, serials, amount, status, order id and every webhook event (event id, type, delivery count, outcome, first and last received), newest event first. Serials are listed while the payment holds or owns them, so an expired unpaid hold shows none. |

Drops cannot be edited or deleted. Pausing a live drop is proposed in `DECISIONS.md` and not built.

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

The `test` suites use a separate database and a fake clock. The `proof` suite is black-box: it talks to the
running stack only through the public api, the admin test hooks (`VERIFY_MODE`, on by default in
`docker-compose.yml`) and the mock provider's control route, so it needs the stack up (`docker compose up -d --build`).
It prints one line per proof with the stock numbers and exits 0 only if all pass:

```
PASS  proof 1  stock=50 sold=50 reserved=0 available=0  500 parallel reserve-and-pay attempts on 50 units: exactly 50 purchases, stock ends at 0
PASS  proof 2  [2a] stock=10 sold=1 reserved=0 available=9  [2b] stock=100 sold=0 reserved=2 available=98  one serial has one winner; ...
PASS  proof 3  [3a] stock=5 sold=1 reserved=0 available=4  [3b] stock=5 sold=1 reserved=0 available=4  a success delivered 3 times and a late failed after it give exactly 1 order and correct stock
PASS  proof 4  stock=2 sold=0 reserved=2 available=0  with a controlled clock an unpaid hold expires, its units return to stock and another player takes them
ALL PROOFS PASSED
```

1. 500 players reserve, pay and confirm in parallel on 50 units: exactly 50 purchases, 450 `INSUFFICIENT_STOCK`.
2. 20 players reserve serial 7 together: one winner; one player sends 20 parallel reserves against a limit of 2: two units.
3. The same success webhook three times, then a late failure: one order, `succeeded`, stock `sold=1`.
4. An unpaid hold expires after the api clock is advanced, its units return to stock and another player reserves them.

Each run leaves `[proof]` drops and players named `pf1-...`, `pf2a-...`, `pf2b-...`, `pf3-...`, `pf3b-...` and `pf4-...` in the database; `docker compose down -v` resets everything.
In Claude Code the same run is the project skill `verify-dropvault` (`.claude/skills/verify-dropvault/SKILL.md`),
which runs the command above and reports the table without editing anything.

Last full run on the final code: lint, typecheck and build clean; the api suite 78 tests in 11 files and the
payment-mock suite 8 tests, all passing; the proof suite three times in a row, all four proofs each time.
The web screens have no unit tests: they were checked in real Chrome with scripts (not kept in this repository)
that compare what the page shows with the api, the mail catcher and a QR decoder.

## What was cut

Cut from the bottom of the brief's three levels, nothing from "must work":

- **Optional extras (brief section 5), none built:** no push of live stock to players (the offer page re-reads
  every 5 s and the catalog every 15 s, and both refresh after a reserve or a payment); no stock meter component;
  no manual refund; no virtual queue or waiting room; no back-office extras (pause, add stock, sales chart, CSV
  export, fraud flags); no player extras (wishlist, notify-on-drop, bundle discounts, receipt email beyond the
  mocked gift mail).
- **The back-office capability I propose, not built:** pausing and resuming a live drop. The design is in
  `DECISIONS.md`.
- **Not built inside the required scope:** editing or deleting a drop after it is created; paging in the api for
  the drops list and My purchases (the back-office drops list pages in the browser); a refund for a payment that
  arrived after its hold expired (it is recorded as `refund_required`; the mock provider has no refund, and nothing
  claims one happened).
- **Out of scope by the brief:** a real payment provider, real email, cloud deployment, mobile apps, several
  currencies (USD only), several languages.
- **Written, not built, as pre-production work:** rate limiting, bot protection at the opening, deeper input
  validation and the rest of the list in `DECISIONS.md` under "Security baseline".
- **Known limits of what is built** are listed with the screens they belong to ("Web app") and in the plan notes of
  each task.

## Scoring criteria

No scoring criteria, review notes or other submissions for this test were seen or used. This was built from the
brief alone.
