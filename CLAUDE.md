# DropVault

A limited-drop store for in-game offers: pooled and numbered stock, short reservations,
purchase confirmed only by a signed payment-provider webhook, gifts with a one-time claim
link, and a role-protected back office.

## Project goals and scope

- The official AC11 candidate brief is the only source of product requirements.
- Do not look for scoring criteria, review notes or other submissions. If any were seen,
  say so; never use them.
- Prioritize inventory correctness, payment integrity, security and reproducibility.
  A plain UI with a correct inventory core beats a polished UI that sells unit 5,001.
- Keep the system simple enough that its owner can explain every part and change it live
  with Claude in a 60-minute session. Simple is fine; correct is required.
- Respect the three levels of the brief: must work, must be decided in writing, optional.
  Do not start an optional item until the levels above it are solid. Cut from the bottom up
  and say what was cut in `README.md`.
- If the brief conflicts with the implementation or a written decision, surface the
  conflict before changing behavior.
- Written answers must match the code. A change that makes a statement in `DECISIONS.md`
  false updates `DECISIONS.md` in the same commit.

## Stack and constraints chosen by the owner

- React + TypeScript frontend, NestJS + TypeScript backend, PostgreSQL, Redis.
- PostgreSQL is the source of truth for stock, reservations, per-player limits, payments
  and orders. Redis is for caching and for state that can be lost or rebuilt without
  affecting correctness. If a Redis counter is ever used on the hot path, the database
  constraints must still make overselling impossible when Redis is stale, empty or
  restarted.
- All code is written fresh in this repository: no files copied from other projects,
  starter kits or boilerplates.
- Commits use the author email in this repository's local git config
  (`git config user.email`). Check it before the first commit and never change it
  afterwards.

## Layout

- `apps/api` — Node.js + TypeScript backend.
- `apps/payment-mock` — fake payment provider with a pay page (succeed / fail / slow) and a
  webhook sender that can repeat, delay and reorder events.
- `apps/web` — React + TypeScript frontend with its own component layer.
- `.claude/skills/verify-dropvault/SKILL.md` — runs the four proof tests against the running
  stack and prints a short pass/fail report with stock numbers.
- `README.md` — what it is, how to run it, test logins, what was cut.
- `DECISIONS.md` — the seven decisions, the written KPIs, the scale write-up, the AI workflow.
- `AI_LOG.md` — the main prompts given to Claude, word for word and in order.

## Invariants — do not break these

1. **Stock:** for every offer `sold + reserved <= stock`; counters never go below zero;
   available stock is `stock - sold - reserved`. The database enforces it with a constraint,
   not only application code.
2. **Numbered stock:** a serial is sold at most once and is held by at most one live
   reservation at a time. "Any available" never returns a serial someone else holds.
3. **Stock writes** happen in one inventory module only. No other file changes stock
   counters or unit status.
4. **Per-player limit:** read from the offer's configured value (set in the back office),
   never hard-coded. It counts units per recipient, so a gift counts toward the recipient,
   not the buyer. It must hold when one player sends many parallel requests, so enforce it
   atomically in the database, never with read-then-write.
5. **Clock:** business time comes from an injected clock. No SQL `now()` /
   `CURRENT_TIMESTAMP` and no `new Date()` / `Date.now()` for business decisions outside the
   clock module. Pass `now` as a parameter. The expiry test depends on this.
6. **Reservations** are all-or-nothing for several units, and are never extended or renewed.
   Their time-to-live is configurable and defaults to 7 minutes.
7. A purchase is confirmed **only** by a verified webhook, never by the browser redirect or
   a client-supplied status.
8. **Webhooks:** verify the signature before any mutation. Handle each event idempotently.
   The payment state machine has explicit allowed transitions, and a late or out-of-order
   event never undoes a terminal outcome (a `failed` arriving after `succeeded` changes
   nothing). One payment gives exactly one outcome and at most one order.
9. **Late payment:** a success that arrives after expiry never re-takes stock that was
   released or resold. It follows decision 5 in `DECISIONS.md`. Do not claim a refund
   happened unless the mock provider really implements it.
10. **Atomicity:** reservation state, stock, payment state and order creation change in the
    same transaction. Make no payment-provider network call while holding database locks.
11. **Locking:** use one lock order everywhere and write it down in decision 2 of
    `DECISIONS.md`. Do not write two tables from independent statements whose order is
    undefined.
12. **Expiry** is safe to run repeatedly and from several workers, and releases each hold
    exactly once.

## Reservation and inventory

- The backend enforces opening time, end time, quantity, available stock and the per-player
  limit, including on direct API calls. A drop cannot be reserved before it opens.
- Quantity is a positive integer within a maximum that is written in `DECISIONS.md`.
- Drop state (upcoming, live, sold out, ended) is computed on the server from the clock,
  the opening and end times and the stock. The UI only displays it.
- Correctness must not depend on frontend state, a single API instance or in-memory locks.
- When changing a transaction, reason about rollback, concurrent execution and the
  boundary instants (exactly at opening, at expiry, at the end time).
- Keep transactions small.

## Payments, gifts and receipts

- Treat redirects and client-provided payment status as untrusted. They may inform the UI
  and must never confirm a purchase.
- Validate the webhook payload and its link to the intended reservation and payment, and
  check amount and currency where the mock contract has them.
- Failed payments never create a confirmed order. Duplicates, concurrent duplicates and
  several success events for one reservation never create a second order.
- Review expiry-versus-webhook races, delayed events and out-of-order delivery whenever
  payment or reservation code changes.
- A receipt has an unguessable ID and a QR code that encodes it. Receipt IDs and QR payloads
  cannot be enumerated.
- A gift goes to another player ID. The recipient gets a one-time claim link whose token is
  unguessable, expires and works once. Delivery is mocked (log or local mail catcher). The
  gift also appears in the recipient's My purchases.

## Backend and security

- A player can never read another player's purchases; the server checks ownership, not
  the UI.
- Back-office routes are authorized on the server by role. A player account cannot reach
  them, and tests cover it.
- Derive the player from the authenticated session, never from a client-supplied ID, except
  where the brief names a recipient ID for a gift.
- Webhook signatures are verified on the server. An unsigned or tampered webhook changes
  nothing.
- No secrets in the repository, logs, documentation or the frontend bundle. Do not expose
  tokens, webhook secrets or internal error details.
- Validate and normalize external input. Use parameterized queries and cast raw SQL
  parameters explicitly.
- Schema changes go through migrations. Do not weaken or bypass a constraint to make a test
  pass.
- Anything not built (rate limiting, bot protection at drop opening, deeper input
  validation) is written down in `DECISIONS.md` as what would be added before production.
- Prefer explicit types and straightforward code. Avoid unjustified `any`, unsafe casts,
  blanket error suppression and speculative abstractions.

## Frontend and design system

- Build an own component layer on a base library and theme it; do not ship the library's
  defaults.
- Two components are own extension work: the **serial picker** (grid showing free,
  reserved-by-others, reserved-by-me and sold, usable with the keyboard) and the
  **date-time range filter** (from date and time to date and time picked in one control, no
  separate time inputs beside a date picker).
- The API is the authority for stock, reservation expiry and purchase status. Never confirm
  a purchase optimistically; refresh authoritative state after relevant mutations.
- Handle loading, empty, error, sold-out and expired states. Prevent duplicate submissions
  while a request is pending. Keep countdowns consistent with the backend deadlines and
  clean up timers and subscriptions.
- Check UI changes in a real browser; typecheck and build do not prove behavior.

## Testing and verification

- Write the failing test first for bug fixes and behavior changes. Use the injected fake
  clock; never wait in real time for an expiry.
- Four proof tests are mandatory and run against real PostgreSQL behavior, not mocks that
  hide concurrency:
  1. 500 parallel reserve-and-pay attempts on a pooled drop with 50 units give exactly 50
     confirmed purchases and stock ends at 0.
  2. Parallel attempts on the same serial give 1 winner, and one player firing 20 parallel
     requests against a limit of 2 gets at most 2 units.
  3. The same succeeded webhook delivered 3 times, plus a late failed after it, gives exactly
     1 confirmed order and correct stock.
  4. With a controlled clock, an unpaid reservation expires, its units return to stock, and
     another player can reserve them.
- A test that guards a lock or condition must be seen to fail without it. Prove it in a
  disposable environment and restore the correct code afterwards.
- The verify skill runs those four tests against the running stack and prints stock numbers.
- Cover multi-unit atomicity, opening, end and expiry boundaries, late payments,
  expiry/payment races and authorization when the code that affects them changes.
- Run focused tests while working, then the full suite, lint, typecheck and build before
  calling work ready. Repeat concurrency tests.
- Do not weaken assertions, skip a failing test or change a requirement to get a green
  build. Report actual commands and results, and anything that could not be run.

## AI-assisted development workflow

1. **Understand:** read the brief, the relevant code, tests and written decisions first.
2. **Plan:** for non-trivial work, state the approach, the invariants it touches, the main
   alternative with its trade-off, failure modes and how it will be verified.
3. **Confirm:** ask the owner before material changes to architecture, inventory or payment
   semantics, security boundaries, schema design, dependencies or scope. The owner has to
   defend these choices live.
4. **Implement:** make the smallest coherent change and preserve unrelated changes.
5. **Verify:** run the tests, read the diff, check the invariants above.
6. **Review:** look for races, authorization gaps, regressions and needless complexity.
   For a final audit, verify independently of earlier claims.
7. **Report:** changes, decisions, real verification results, remaining risks.

Read-only audits stay read-only until fixes are authorized.

## Documentation and Git

- One commit per completed task. Never squash, backdate or rewrite history; the brief asks
  for a real history.
- Look at `git status` and the diff before committing. Do not revert unrelated changes.
- Before every commit, append the owner's new prompts to `AI_LOG.md`, word for word and in
  order. Never reconstruct a missing prompt or change an old entry. Flag any secret that
  slipped into the log before committing.
- Keep `DECISIONS.md` consistent with the code: for each of the seven decisions record the
  options considered, the choice and the accepted trade-off. Add the written KPIs and the
  scale write-up (300,000 players in 10 seconds, 10,000 units: what breaks first, what to
  change, which AWS services).
- Document one real case where Claude was wrong and how it was caught and fixed. Separate
  human review from automated review and never invent a human contribution.
- Update `README.md` when setup, configuration, logins, tests or omissions change.
- Do not commit generated files, dependency folders or secrets. Do not push or change the
  repository's visibility without the owner's say-so.

## Definition of done

A task is done when its acceptance criteria hold, the invariants are preserved, the relevant
checks have run and the result is documented where it needs to be.

Before submission verify: setup takes two commands or fewer and runs from a clean machine in
under 10 minutes by following the README; the four proof tests and the verify skill pass; the
browser flows work; the written decisions match the code; the history is real. Separate
blockers from optional work, state the limitations, and never report `READY` just because
the code is written.
