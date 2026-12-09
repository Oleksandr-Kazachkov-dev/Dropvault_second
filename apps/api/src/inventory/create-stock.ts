import type { PoolClient } from 'pg';

export interface NewUnit {
  offerId: string;
  serial: number;
  /** The confirmed reservation that already bought this serial, or null when it is still free. */
  soldReservationId: string | null;
}

/** Insert the serials of numbered offers. Units are written only by the inventory module. */
export async function insertUnits(client: Pick<PoolClient, 'query'>, units: readonly NewUnit[], now: Date): Promise<void> {
  if (units.length === 0) return;
  await client.query(
    `INSERT INTO units (offer_id, serial, status, reservation_id, updated_at)
     SELECT u.offer_id, u.serial, CASE WHEN u.reservation_id IS NULL THEN 'free' ELSE 'sold' END, u.reservation_id, $4::timestamptz
     FROM unnest($1::uuid[], $2::int[], $3::uuid[]) AS u(offer_id, serial, reservation_id)`,
    [units.map((unit) => unit.offerId), units.map((unit) => unit.serial), units.map((unit) => unit.soldReservationId), now.toISOString()],
  );
}
