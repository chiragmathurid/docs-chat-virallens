/**
 * Sign-in sessions with rotating refresh tokens.
 *
 * - The access token is a JWT that lasts 15 minutes and is checked without a database query.
 * - The refresh token is 256 random bits, kept in the database only as a SHA-256 hash, so a
 *   leaked database can't be used to sign in. Each one works once: using it returns the next.
 * - If a used token comes back, two parties hold it and we can't tell which is the owner, so the
 *   whole session ends and both must sign in again.
 *
 * Every change to a session locks its row first. Without that, a stolen token being rotated at
 * the same moment as the session is revoked could leave a live token behind.
 */
import { createHash, randomBytes } from "node:crypto";
import type pg from "pg";
import { pool, tx } from "./db.js";

/** Signed out after this long without a visit. */
const IDLE_DAYS = 7;
/** Signed out after this long regardless of activity. */
const MAX_DAYS = 30;
/**
 * A token used moments ago is accepted again: two tabs can refresh at once, and a response can be
 * lost on a bad connection. Neither should look like theft.
 */
const REUSE_GRACE_SECONDS = 30;

const hash = (token: string) => createHash("sha256").update(token).digest("hex");

async function issue(client: pg.PoolClient, sessionId: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await client.query(
    `INSERT INTO refresh_tokens (session_id, token_hash, expires_at)
     SELECT id, $2, least(now() + make_interval(days => $3), expires_at) FROM sessions WHERE id = $1`,
    [sessionId, hash(token), IDLE_DAYS],
  );
  return token;
}

/** Starts a session and returns its first refresh token. */
export async function startSession(userId: string): Promise<string> {
  return tx(async (client) => {
    await client.query("DELETE FROM sessions WHERE user_id = $1 AND expires_at < now()", [userId]);
    const { rows } = await client.query<{ id: string }>(
      "INSERT INTO sessions (user_id, expires_at) VALUES ($1, now() + make_interval(days => $2)) RETURNING id",
      [userId, MAX_DAYS],
    );
    return issue(client, rows[0]!.id);
  });
}

/** Swaps a refresh token for a new one. Returns null if the user has to sign in again. */
export async function rotateSession(token: string): Promise<{ userId: string; refreshToken: string } | null> {
  return tx(async (client) => {
    const session = await client.query<{ id: string; user_id: string }>(
      `SELECT id, user_id FROM sessions
        WHERE id = (SELECT session_id FROM refresh_tokens WHERE token_hash = $1) FOR UPDATE`,
      [hash(token)],
    );
    const { id, user_id: userId } = session.rows[0] ?? {};
    if (!id || !userId) return null;

    // Read the token only now that the session is locked, so its state can't change underneath us.
    const found = await client.query<{ expired: boolean; reused: boolean }>(
      `SELECT expires_at < now() AS expired,
              coalesce(used_at < now() - make_interval(secs => $2), false) AS reused
         FROM refresh_tokens WHERE token_hash = $1`,
      [hash(token), REUSE_GRACE_SECONDS],
    );
    const state = found.rows[0];
    if (!state) return null;
    if (state.expired || state.reused) {
      if (state.reused) console.warn("[auth] a used refresh token came back; session ended");
      await client.query("DELETE FROM sessions WHERE id = $1", [id]);
      return null;
    }
    await client.query("UPDATE refresh_tokens SET used_at = coalesce(used_at, now()) WHERE token_hash = $1", [
      hash(token),
    ]);
    return { userId, refreshToken: await issue(client, id) };
  });
}

/** Signing out: the session and all its refresh tokens are deleted. */
export async function endSession(token: string): Promise<void> {
  await pool.query(
    "DELETE FROM sessions WHERE id = (SELECT session_id FROM refresh_tokens WHERE token_hash = $1)",
    [hash(token)],
  );
}
