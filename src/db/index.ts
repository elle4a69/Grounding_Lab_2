import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

export const createPool = () => {
  if (!global._postgresPool) {
    const sqlHost = process.env.SQL_HOST?.trim();
    const isUnixSocket = Boolean(sqlHost && sqlHost.startsWith('/'));
    const parsedPort = process.env.SQL_PORT ? Number(process.env.SQL_PORT) : undefined;
    const poolConfig = process.env.DATABASE_URL
      ? {
          connectionString: process.env.DATABASE_URL,
          max: 10,
          connectionTimeoutMillis: 15000,
        }
      : {
          host: sqlHost,
          ...(!isUnixSocket && parsedPort && Number.isFinite(parsedPort)
            ? { port: parsedPort }
            : {}),
          user: process.env.SQL_USER,
          password: process.env.SQL_PASSWORD,
          database: process.env.SQL_DB_NAME,
          max: 10,
          connectionTimeoutMillis: 15000,
        };

    global._postgresPool = new Pool(poolConfig);

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
};

const pool = createPool();
export const db = drizzle(pool, { schema });

export interface DatabaseHealthStatus {
  configured: boolean;
  connected: boolean;
  latencyMs?: number;
  port?: number;
  error?: string;
}

export function isDatabaseConfigured(): boolean {
  return Boolean(
    process.env.DATABASE_URL?.trim() ||
      (process.env.SQL_HOST?.trim() && process.env.SQL_DB_NAME?.trim())
  );
}

export async function checkDatabaseHealth(timeoutMs = 1500): Promise<DatabaseHealthStatus> {
  const configured = isDatabaseConfigured();
  let port: number | undefined;
  if (process.env.DATABASE_URL) {
    try {
      const parsed = new URL(process.env.DATABASE_URL);
      port = parsed.port ? Number(parsed.port) : 5432;
    } catch {
      port = undefined;
    }
  } else if (process.env.SQL_PORT) {
    const p = Number(process.env.SQL_PORT);
    port = Number.isFinite(p) ? p : undefined;
  }

  if (!configured) {
    return {
      configured: false,
      connected: false,
      port,
      error: 'DATABASE_URL / SQL_HOST not configured.',
    };
  }

  const started = Date.now();
  try {
    await Promise.race([
      pool.query('SELECT 1 AS ok'),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`DB health check timed out after ${timeoutMs}ms`)), timeoutMs)
      ),
    ]);
    return {
      configured: true,
      connected: true,
      latencyMs: Date.now() - started,
      port,
    };
  } catch (err: unknown) {
    return {
      configured: true,
      connected: false,
      latencyMs: Date.now() - started,
      port,
      error: err instanceof Error ? err.message : 'Database connection failed',
    };
  }
}
