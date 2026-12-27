import { db } from './db.js';
import { redis, GEO_KEY, SEEN_KEY } from './redis.js';
import { OFFLINE_AFTER_MS } from './locations.js';

const SPEED_KMH = 20;
const ROAD_FACTOR = 1.3;
export const PREP_MINUTES = 15;

interface Point { lat: number; lng: number }

function km(a: Point, b: Point) {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
const minutes = (a: Point, b: Point) => (km(a, b) * ROAD_FACTOR * 60) / SPEED_KMH;

export async function riderLocation(riderId: string): Promise<Point | null> {
  const [pos] = await redis.geopos(GEO_KEY, riderId);
  const seen = Number(await redis.zscore(SEEN_KEY, riderId));
  if (!pos || Date.now() - seen > OFFLINE_AFTER_MS) return null;
  return { lng: Number(pos[0]), lat: Number(pos[1]) };
}

/** Everything a customer may know about an order, read from the database and Redis. */
export async function snapshot(orderId: string) {
  const { rows } = await db.query(
    `SELECT o.id, o.status, o.total, o.rider_id, o.customer_id, o.paid_at, o.created_at,
            r.lat AS rlat, r.lng AS rlng, c.lat AS clat, c.lng AS clng,
            (SELECT json_object_agg(status, at) FROM order_events WHERE order_id = o.id) AS times
     FROM orders o JOIN users r ON r.id = o.restaurant_id JOIN users c ON c.id = o.customer_id
     WHERE o.id = $1`, [orderId]);
  const o = rows[0];
  if (!o) return null;
  const location = o.rider_id ? await riderLocation(o.rider_id) : null;
  const restaurant = o.rlat === null ? null : { lat: o.rlat, lng: o.rlng };
  const customer = o.clat === null ? null : { lat: o.clat, lng: o.clng };

  let eta: number | null = null;
  if (restaurant && customer && o.status !== 'DELIVERED' && o.status !== 'CANCELLED') {
    const ride = minutes(restaurant, customer);
    const acceptedAt = o.times?.ACCEPTED ? Date.parse(o.times.ACCEPTED) : Date.now();
    const prepLeft = o.status === 'READY' ? 0
      : Math.max(1, PREP_MINUTES - (Date.now() - acceptedAt) / 60_000);
    if (o.status === 'PICKED_UP') eta = location ? minutes(location, customer) : ride;
    else eta = Math.max(prepLeft, location ? minutes(location, restaurant) : 0) + ride;
    eta = Math.max(1, Math.ceil(eta));
  }
  return {
    id: o.id as string, status: o.status as string, total: o.total as number,
    paid: o.paid_at !== null, rider_id: o.rider_id as string | null,
    customer_id: o.customer_id as string, rider_location: location, eta_minutes: eta,
    created_at: o.created_at as Date, timeline: (o.times ?? {}) as Record<string, string>,
  };
}
