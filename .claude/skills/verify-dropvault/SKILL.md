---
name: verify-dropvault
description: Run the four DropVault proof tests against the running stack and report PASS or FAIL for each with the stock numbers. Use when asked to verify DropVault, to prove inventory and payment correctness, or before calling work ready. Read-only: it never edits code.
---

# verify-dropvault

Runs the four mandatory proofs as black-box tests against the stack that is running now, through the public
api, the admin test hooks and the mock provider's control route. It needs no database access and no webhook
secret. It never edits code, never restarts the stack and never fixes a failure; it reports.

## The four proofs

1. **Pooled stock never oversells:** 500 players run reserve, check out and pay in parallel on a drop of 50
   units. Expected: exactly 50 purchases, 450 `INSUFFICIENT_STOCK`, 50 orders, stock ends at 0.
2. **One serial, one winner, and the per-player limit:** (2a) 20 players reserve serial 7 together: 1 winner, and
   the serial is sold once. (2b) one player sends 20 parallel reserves against a limit of 2: exactly 2 units.
3. **Webhook idempotency:** (3a) the same success delivered 3 times, one after another, then a late failure:
   exactly 1 order, status `succeeded`, stock `sold=1 reserved=0`. (3b) three copies of one success sent at the
   same moment: exactly 1 order, stock `sold=1 reserved=0`.
4. **Expiry with a controlled clock:** an unpaid hold expires after the api clock is moved past it, its units
   return to stock and another player reserves them. The clock is put back to real time afterwards.

## Steps

1. Check that the stack is up:

   ```bash
   docker compose ps
   ```

   `api`, `payment-mock`, `db` and `redis` must be `running` and `healthy`. If the stack is not up, say so and
   stop, or, if the user asked you to start it, run `docker compose up -d --build` and wait until `api` is healthy.
   `VERIFY_MODE` must be `true` (it is by default in `docker-compose.yml`); without it the test hooks answer 404.

2. Run the proofs. This builds the runner image and takes well under a minute:

   ```bash
   docker compose run --rm --build proof
   ```

3. Relay the report. The run ends with one line per proof, then a verdict:

   ```
   PASS  proof 1  stock=50 sold=50 reserved=0 available=0  <what it shows>
   PASS  proof 2  [2a] stock=10 sold=1 reserved=0 available=9  [2b] stock=100 sold=0 reserved=2 available=98  <what it shows>
   PASS  proof 3  [3a] stock=5 sold=1 reserved=0 available=4  [3b] stock=5 sold=1 reserved=0 available=4  <what it shows>
   PASS  proof 4  stock=2 sold=0 reserved=2 available=0  <what it shows>
   ALL PROOFS PASSED
   ```

   Copy those lines verbatim into a table (proof, result, stock, sold, reserved, available) and give the exit code
   of the command (`0` only when every proof passed). A failing proof is followed by indented lines with the first
   assertion that failed; quote them. `stock=n/a` means the proof failed before it could read the stock.

4. If a proof fails, report which invariant it names and the values it saw. Do not change code, do not rerun
   until it passes and do not weaken an assertion. A proof that fails once and passes once is a race: say so and
   give both outcomes.

## Notes

- Each run adds `[proof]` drops and players named `pf1-...`, `pf2a-...`, `pf2b-...`, `pf3-...`, `pf3b-...` and `pf4-...` to the stack's database. They are harmless and are removed
  by `docker compose down -v`, which also resets the whole database.
- Proofs run one file at a time because proof 4 moves the api's shared clock; do not run them in parallel.
- Admin login for the runner comes from `ADMIN_USERNAME` and `ADMIN_PASSWORD` in the `proof` service of
  `docker-compose.yml` (the documented local demo admin), not from this skill.
