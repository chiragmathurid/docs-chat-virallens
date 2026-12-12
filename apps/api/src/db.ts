import dns from "node:dns";
import { readFile } from "node:fs/promises";
import net from "node:net";
import pg from "pg";
import { config } from "./config.js";

// Some hosts (Render's free plan) have no IPv6 route, and Node's default "happy eyeballs"
// gives each address only 250 ms. While a large upload keeps the CPU busy, the IPv4 attempt
// misses that window and the query fails with ETIMEDOUT. Connect over IPv4 first, with the
// normal connect timeout instead of the 250 ms race.
dns.setDefaultResultOrder("ipv4first");
net.setDefaultAutoSelectFamily(false);

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: 10,
  // Keep connections open between requests (the default closes them after 10 s idle), so a
  // request rarely has to open a new one, and fail clearly rather than hang if the DB is down.
  idleTimeoutMillis: 5 * 60_000,
  connectionTimeoutMillis: 30_000,
  keepAlive: true,
});

/** Embeddings are written as pgvector text literals ('[0.1,0.2,...]'); never read back. */
export function toVectorLiteral(v: number[]): string {
  return `[${v.join(",")}]`;
}

export async function migrate(): Promise<void> {
  const sql = await readFile(new URL("./schema.sql", import.meta.url), "utf8");
  await pool.query(sql);
}

/** Run fn inside a transaction; commits on success, rolls back on throw. */
export async function tx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
