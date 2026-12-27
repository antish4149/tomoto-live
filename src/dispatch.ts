import { Worker } from 'bullmq';
import { db, transaction } from './db.js';
import { AppError } from './errors.js';
import { nearestRiders, pruneOffline } from './locations.js';
import { enqueueDispatch, queueConnection } from './queue.js';

const OFFER_SECONDS = Number(process.env.OFFER_TIMEOUT_SECONDS ?? 30);
const RADIUS_KM = Number(process.env.DISPATCH_RADIUS_KM ?? 5);

/*
 * Lock order everywhere is: order row -> offer row -> rider row.
 * Keeping one order avoids deadlocks.
 */

/** Offer a READY order to the nearest rider with spare capacity. Safe to run repeatedly. */
export function dispatchOrder(orderId: string) {
  return transaction(async (tx) => {
    const { rows } = await tx.query(
      `SELECT o.status, r.lat, r.lng FROM orders o JOIN users r ON r.id = o.restaurant_id
       WHERE o.id=$1 FOR UPDATE OF o`, [orderId]);
    const order = rows[0];
    if (!order || order.status !== 'READY' || order.lat === null || order.lng === null) return null;

    const live = await tx.query(
      `SELECT 1 FROM offers WHERE order_id=$1 AND status IN ('PENDING','ACCEPTED')`, [orderId]);
    if (live.rowCount) return null;

    // riders who recently ignored this order are skipped for two minutes
    const tried = await tx.query(
      `SELECT rider_id FROM offers WHERE order_id=$1 AND created_at > now() - interval '2 minutes'`,
      [orderId]);
    const skip = new Set(tried.rows.map((t) => t.rider_id));

    for (const riderId of await nearestRiders(order.lat, order.lng, RADIUS_KM)) {
      if (skip.has(riderId)) continue;
      // check and reserve in one statement: parallel dispatches cannot overshoot capacity
      const reserved = await tx.query(
        `UPDATE users SET active_load = active_load + 1
         WHERE id=$1 AND role='rider' AND active_load < capacity`, [riderId]);
      if (!reserved.rowCount) continue;
      const offer = await tx.query(
        `INSERT INTO offers (order_id, rider_id, expires_at)
         VALUES ($1,$2, clock_timestamp() + make_interval(secs => $3)) RETURNING id`,
        [orderId, riderId, OFFER_SECONDS]);
      return offer.rows[0].id as string;
    }
    return null; // nobody free: the sweeper retries
  });
}

export function acceptOffer(offerId: string, riderId: string) {
  return transaction(async (tx) => {
    const found = await tx.query('SELECT order_id FROM offers WHERE id=$1 AND rider_id=$2', [offerId, riderId]);
    if (!found.rows[0]) throw new AppError(404, 'OFFER_NOT_FOUND', 'Offer not found');
    const orderId: string = found.rows[0].order_id;
    await tx.query('SELECT 1 FROM orders WHERE id=$1 FOR UPDATE', [orderId]);

    const won = await tx.query(
      `UPDATE offers SET status='ACCEPTED'
       WHERE id=$1 AND status='PENDING' AND expires_at > clock_timestamp()`, [offerId]);
    if (!won.rowCount) {
      const now = await tx.query('SELECT status FROM offers WHERE id=$1', [offerId]);
      if (now.rows[0].status !== 'ACCEPTED') {
        throw new AppError(409, 'OFFER_EXPIRED', 'This offer is no longer available');
      }
    } else {
      await tx.query('UPDATE orders SET rider_id=$2 WHERE id=$1', [orderId, riderId]);
    }
    return { offer_id: offerId, order_id: orderId, status: 'ACCEPTED' };
  });
}

async function expireOffer(offerId: string, orderId: string) {
  const expired = await transaction(async (tx) => {
    await tx.query('SELECT 1 FROM orders WHERE id=$1 FOR UPDATE', [orderId]);
    const { rows } = await tx.query(
      `UPDATE offers SET status='EXPIRED'
       WHERE id=$1 AND status='PENDING' AND expires_at <= clock_timestamp() RETURNING rider_id`, [offerId]);
    if (!rows[0]) return false; // accepted or cancelled in the meantime
    await tx.query('UPDATE users SET active_load = active_load - 1 WHERE id=$1', [rows[0].rider_id]);
    return true;
  });
  if (expired) await enqueueDispatch(orderId);
}

/** Recovers from expired offers, lost jobs and "no rider was free". */
async function sweep() {
  const due = await db.query(
    `SELECT id, order_id FROM offers WHERE status='PENDING' AND expires_at <= now() LIMIT 500`);
  for (const offer of due.rows) await expireOffer(offer.id, offer.order_id);

  const waiting = await db.query(
    `SELECT id FROM orders o WHERE status='READY' AND NOT EXISTS (
       SELECT 1 FROM offers f WHERE f.order_id=o.id AND f.status IN ('PENDING','ACCEPTED'))
     ORDER BY created_at LIMIT 500`);
  await Promise.all(waiting.rows.map((o) => enqueueDispatch(o.id)));
  await pruneOffline();
}

export function startDispatch(log: (err: unknown) => void) {
  const worker = new Worker('dispatch', async (job) => { await dispatchOrder(job.data.orderId); },
    { connection: queueConnection(), concurrency: 10 });
  worker.on('error', log);
  worker.on('failed', (_job, err) => log(err));

  const tick = async () => {
    try { await sweep(); } catch (err) { log(err); }
    setTimeout(tick, 1000);
  };
  void tick();
}
