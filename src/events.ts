import { redis } from './redis.js';

type Listener = (channel: string) => void;
const listeners = new Map<string, Set<Listener>>();

// one Redis subscriber per process, shared by every SSE connection
const subscriber = redis.duplicate();
subscriber.on('message', (channel: string) => listeners.get(channel)?.forEach((fn) => fn(channel)));

export async function listen(channel: string, fn: Listener) {
  let set = listeners.get(channel);
  if (!set) {
    listeners.set(channel, (set = new Set()));
    await subscriber.subscribe(channel);
  }
  set.add(fn);
  return () => {
    set!.delete(fn);
    if (!set!.size && listeners.get(channel) === set) {
      listeners.delete(channel);
      void subscriber.unsubscribe(channel);
    }
  };
}
export const orderChanged = (orderId: string) => redis.publish(`order:${orderId}`, '1');
