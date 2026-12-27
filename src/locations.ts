import { redis, GEO_KEY, SEEN_KEY } from './redis.js';

export const OFFLINE_AFTER_MS = 60_000;

/** One round trip to Redis per ping; Postgres is never touched. */
export async function saveLocation(riderId: string, lat: number, lng: number) {
  await redis.multi().geoadd(GEO_KEY, lng, lat, riderId).zadd(SEEN_KEY, Date.now(), riderId)
    .publish(`rider:${riderId}`, '1').exec();
}

/** Online riders within the radius, nearest first. */
export async function nearestRiders(lat: number, lng: number, radiusKm: number): Promise<string[]> {
  const ids = (await redis.call('GEOSEARCH', GEO_KEY, 'FROMLONLAT', lng, lat,
    'BYRADIUS', radiusKm, 'km', 'ASC', 'COUNT', 500)) as string[];
  if (!ids.length) return [];
  const seen = (await redis.call('ZMSCORE', SEEN_KEY, ...ids)) as (string | null)[];
  const cutoff = Date.now() - OFFLINE_AFTER_MS;
  return ids.filter((_, i) => Number(seen[i] ?? 0) >= cutoff);
}

// atomic, so a ping arriving during cleanup cannot be lost half-way
const PRUNE = `
local stale = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', ARGV[1], 'LIMIT', 0, 1000)
if #stale > 0 then
  redis.call('ZREM', KEYS[1], unpack(stale))
  redis.call('ZREM', KEYS[2], unpack(stale))
end
return #stale`;

export const pruneOffline = () => redis.eval(PRUNE, 2, GEO_KEY, SEEN_KEY, Date.now() - OFFLINE_AFTER_MS);
