import { Redis } from 'ioredis';
import { config } from './config.js';

// family: 0 allows IPv4 and IPv6 (needed on some private networks)
export const redis = new Redis(config.redisUrl, { family: 0 });
export const GEO_KEY = 'riders:geo';
export const SEEN_KEY = 'riders:seen';
