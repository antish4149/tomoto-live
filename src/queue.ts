import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { config } from './config.js';

export const queueConnection = () =>
  new Redis(config.redisUrl, { family: 0, maxRetriesPerRequest: null }) as any;

export const dispatchQueue = new Queue('dispatch', { connection: queueConnection() });

/** jobId = orderId, so an order is never queued twice at the same time. */
export const enqueueDispatch = (orderId: string) =>
  dispatchQueue.add('dispatch', { orderId },
    { jobId: orderId, removeOnComplete: true, removeOnFail: true });
