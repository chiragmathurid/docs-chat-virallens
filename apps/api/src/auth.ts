import bcrypt from "bcryptjs";
import type { NextFunction, Request, Response } from "express";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { config } from "./config.js";
import { pool } from "./db.js";
import { endSession, rotateSession, startSession } from "./sessions.js";

const ACCESS_COOKIE = "access";
const REFRESH_COOKIE = "refresh";
const ACCESS_MINUTES = 15;
// The refresh token is only ever sent to the auth routes, not with every request.
const REFRESH_PATH = "/api/auth";
/** The one page a browser opens directly: a document's original file, in a new tab. */
const FILE_URL = /^\/api\/documents\/[0-9a-f-]{36}\/versions\/[0-9a-f-]{36}\/file$/i;

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      userId?: string;
    }
  }
}

/** Returns the authenticated user's id. Only call after requireAuth. */
export function userIdOf(req: Request): string {
  if (!req.userId) throw new Error("userIdOf called on an unauthenticated request");
  return req.userId;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const token = req.cookies?.[ACCESS_COOKIE];
  try {
    const payload = jwt.verify(token ?? "", config.jwtSecret, { algorithms: ["HS256"] }) as { sub: string; typ?: string };
    if (payload.typ !== "access") throw new Error("not an access token");
    req.userId = payload.sub;
  } catch {
    // The web app refreshes and retries on a 401. A link opened in a new tab can't, so send the
    // browser through the refresh route and back (it keeps the #page part itself).
    if (req.method === "GET" && req.get("sec-fetch-mode") === "navigate" && FILE_URL.test(req.originalUrl)) {
      res.redirect(`${REFRESH_PATH}/refresh?next=${encodeURIComponent(req.originalUrl)}`);
      return;
    }
    res.status(401).json({ error: token ? "Session expired, please sign in again" : "Not signed in" });
    return;
  }
  next();
}

const cookieOptions = { httpOnly: true, secure: config.isProduction, sameSite: "lax" } as const;

function setCookies(res: Response, userId: string, refreshToken: string): void {
  const access = jwt.sign({ sub: userId, typ: "access" }, config.jwtSecret, { expiresIn: `${ACCESS_MINUTES}m` });
  res.cookie(ACCESS_COOKIE, access, { ...cookieOptions, maxAge: ACCESS_MINUTES * 60_000, path: "/" });
  // The database decides when a refresh token expires; the cookie only has to outlive it.
  res.cookie(REFRESH_COOKIE, refreshToken, { ...cookieOptions, maxAge: 30 * 24 * 60 * 60_000, path: REFRESH_PATH });
}

function clearCookies(res: Response): void {
  res.clearCookie(ACCESS_COOKIE, { path: "/" });
  res.clearCookie(REFRESH_COOKIE, { path: REFRESH_PATH });
}

const credentials = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address"),
  password: z.string().min(8, "Password must be at least 8 characters").max(200),
});

// Keyed by the account being tried, not by IP: requests arrive through the web app's proxy,
// so many users can share one IP. This also caps password guessing per account.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  keyGenerator: (req) => `auth:${String(req.body?.email ?? "").trim().toLowerCase()}`,
  message: { error: "Too many attempts for this account. Please wait a few minutes and try again." },
});

export const authRouter = Router();

authRouter.post("/signup", authLimiter, async (req, res) => {
  const parsed = credentials.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid input" });
    return;
  }
  const { email, password } = parsed.data;
  const hash = await bcrypt.hash(password, 12);
  const result = await pool.query<{ id: string }>(
    `INSERT INTO users (email, password_hash) VALUES ($1, $2)
     ON CONFLICT (email) DO NOTHING RETURNING id`,
    [email, hash],
  );
  const row = result.rows[0];
  if (!row) {
    res.status(409).json({ error: "An account with this email already exists" });
    return;
  }
  setCookies(res, row.id, await startSession(row.id));
  res.status(201).json({ user: { id: row.id, email } });
});

authRouter.post("/login", authLimiter, async (req, res) => {
  const parsed = credentials.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Enter your email and password" });
    return;
  }
  const { email, password } = parsed.data;
  const result = await pool.query<{ id: string; password_hash: string }>(
    "SELECT id, password_hash FROM users WHERE email = $1",
    [email],
  );
  const user = result.rows[0];
  // Same message for unknown email and wrong password, so emails can't be enumerated.
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    res.status(401).json({ error: "Incorrect email or password" });
    return;
  }
  setCookies(res, user.id, await startSession(user.id));
  res.json({ user: { id: user.id, email } });
});

/** Replaces both tokens. Returns false, with the cookies cleared, if the user must sign in again. */
async function refresh(req: Request, res: Response): Promise<boolean> {
  const token = req.cookies?.[REFRESH_COOKIE];
  const rotated = typeof token === "string" ? await rotateSession(token) : null;
  if (rotated) setCookies(res, rotated.userId, rotated.refreshToken);
  else clearCookies(res);
  return rotated !== null;
}

authRouter.post("/refresh", async (req, res) => {
  if (await refresh(req, res)) return void res.json({ ok: true });
  res.status(401).json({ error: "Session expired, please sign in again" });
});

/** For a file link opened in a new tab: refresh, then go back to it. Only that one URL is allowed. */
authRouter.get("/refresh", async (req, res) => {
  const next = req.query.next;
  if (typeof next !== "string" || !FILE_URL.test(next)) return void res.status(400).json({ error: "Invalid link" });
  res.redirect((await refresh(req, res)) ? next : "/login");
});

authRouter.post("/logout", async (req, res) => {
  const token = req.cookies?.[REFRESH_COOKIE];
  clearCookies(res);
  if (typeof token === "string") await endSession(token);
  res.json({ ok: true });
});

authRouter.get("/me", requireAuth, async (req, res) => {
  const result = await pool.query<{ id: string; email: string }>(
    "SELECT id, email FROM users WHERE id = $1",
    [userIdOf(req)],
  );
  const user = result.rows[0];
  if (!user) {
    clearCookies(res);
    res.status(401).json({ error: "Account not found" });
    return;
  }
  res.json({ user });
});
