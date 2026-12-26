import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { config } from './config.js';

export const db = new pg.Pool({ connectionString: config.databaseUrl, max: 20 });

export async function migrate() {
  await db.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
}
