import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema';
let database: NodePgDatabase<typeof schema> | undefined;
export function getDb() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  return database ??= drizzle(new Pool({
    connectionString: process.env.DATABASE_URL,
    max: process.env.FOLIO_TEST_PROVIDERS === '1' && process.env.FOLIO_TEST_SINGLE_DB_CLIENT === '1' ? 1 : 5,
    connectionTimeoutMillis: 10000,
  }), { schema });
}
