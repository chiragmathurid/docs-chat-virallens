import bcrypt from "bcryptjs";
import type { NextFunction, Request, Response } from "express";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { config } from "./config.js";
import { pool } from "./db.js";

const COOKIE = "session";
const SESSION_DAYS = 7;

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
  const token = req.cookies?.[COOKIE];
  if (!token) {
    res.status(401).json({ error: "Not signed in" });
    return;
  }
  try {
    const payload = jwt.verify(token, config.jwtSecret) as { sub: string };
    req.userId = payload.sub;
    next();
  } catch {
    res.clearCookie(COOKIE);
    res.status(401).json({ error: "Session expired, please sign in again" });
  }
}

function setSession(res: Response, userId: string): void {
  const token = jwt.sign({ sub: userId }, config.jwtSecret, { expiresIn: `${SESSION_DAYS}d` });
  res.cookie(COOKIE, token, {
    httpOnly: true,
    secure: config.isProduction,
    sameSite: "lax",
    maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000,
    path: "/",
  });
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
  setSession(res, row.id);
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
  setSession(res, user.id);
  res.json({ user: { id: user.id, email } });
});

authRouter.post("/logout", (_req, res) => {
  res.clearCookie(COOKIE, { path: "/" });
  res.json({ ok: true });
});

authRouter.get("/me", requireAuth, async (req, res) => {
  const result = await pool.query<{ id: string; email: string }>(
    "SELECT id, email FROM users WHERE id = $1",
    [userIdOf(req)],
  );
  const user = result.rows[0];
  if (!user) {
    res.clearCookie(COOKIE, { path: "/" });
    res.status(401).json({ error: "Account not found" });
    return;
  }
  res.json({ user });
});
