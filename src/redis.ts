import { Redis } from 'ioredis';
import { config } from './config.js';

export const redis = new Redis(config.redisUrl);
export const GEO_KEY = 'riders:geo';
export const SEEN_KEY = 'riders:seen';
