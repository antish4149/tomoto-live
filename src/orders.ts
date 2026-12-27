import type pg from 'pg';
import { transaction } from './db.js';
import { AppError } from './errors.js';
import type { Actor, Role } from './auth.js';

export type Status = 'PLACED' | 'ACCEPTED' | 'READY' | 'PICKED_UP' | 'DELIVERED' | 'CANCELLED';

/** target status -> who may request it, and from which current statuses */
const RULES: Record<string, Partial<Record<Role, Status[]>>> = {
  ACCEPTED: { restaurant: ['PLACED'] },
  READY: { restaurant: ['ACCEPTED'] },
  PICKED_UP: { rider: ['READY'] },
  DELIVERED: { rider: ['PICKED_UP'] },
  CANCELLED: {
    customer: ['PLACED'],
    restaurant: ['PLACED', 'ACCEPTED'],
    admin: ['PLACED', 'ACCEPTED', 'READY'],
  },
};

export function toOrder(row: any) {
  return {
    id: row.id, status: row.status, total: row.total, items: row.items,
    customer_id: row.customer_id, restaurant_id: row.restaurant_id, rider_id: row.rider_id,
    paid: row.paid_at !== null, created_at: row.created_at,
  };
}

/** Orders are invisible (404) to anyone who is not part of them. */
export function assertParticipant(order: any, user: Actor) {
  const owner = { customer: order?.customer_id, restaurant: order?.restaurant_id,
    rider: order?.rider_id, admin: user.sub }[user.role];
  if (!order || owner !== user.sub) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
}

export const addEvent = (tx: pg.PoolClient, orderId: string, status: Status) =>
  tx.query('INSERT INTO order_events (order_id, status) VALUES ($1,$2)', [orderId, status]);

export function changeStatus(orderId: string, to: Status, user: Actor) {
  return transaction(async (tx) => {
    // row lock: concurrent transitions on the same order run one at a time
    const { rows } = await tx.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [orderId]);
    const order = rows[0];
    assertParticipant(order, user);

    const from = RULES[to]?.[user.role];
    if (!from) throw new AppError(403, 'FORBIDDEN', `A ${user.role} cannot set ${to}`);
    if (order.status === to) return toOrder(order); // safe retry
    if (!from.includes(order.status)) {
      throw new AppError(409, 'ILLEGAL_TRANSITION', `Cannot go from ${order.status} to ${to}`);
    }
    if (to === 'ACCEPTED' && !order.paid_at) {
      throw new AppError(409, 'PAYMENT_REQUIRED', 'Order is not paid yet');
    }

    const updated = await tx.query('UPDATE orders SET status=$2 WHERE id=$1 RETURNING *', [orderId, to]);
    await addEvent(tx, orderId, to);

    // free rider capacity exactly once, in the same transaction
    if (to === 'DELIVERED') {
      await tx.query('UPDATE users SET active_load = active_load - 1 WHERE id=$1', [order.rider_id]);
    } else if (to === 'CANCELLED') {
      await tx.query(
        `WITH freed AS (
           UPDATE offers SET status='CANCELLED'
           WHERE order_id=$1 AND status IN ('PENDING','ACCEPTED') RETURNING rider_id)
         UPDATE users SET active_load = active_load - 1 WHERE id IN (SELECT rider_id FROM freed)`,
        [orderId]);
    }
    return toOrder(updated.rows[0]);
  });
}
