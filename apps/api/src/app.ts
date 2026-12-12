import cookieParser from "cookie-parser";
import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import { authRouter, requireAuth } from "./auth.js";
import { chatsRouter } from "./routes/chats.js";
import { documentsRouter } from "./routes/documents.js";

export const app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(helmet());
app.use(express.json({ limit: "100kb" }));
app.use(cookieParser());

app.get("/api/health", (_req, res) => {
  // Render sets RENDER_GIT_COMMIT; reporting it shows which build is live.
  res.json({ ok: true, version: process.env.RENDER_GIT_COMMIT?.slice(0, 7) ?? "dev" });
});
app.use("/api/auth", authRouter);
app.use("/api/documents", requireAuth, documentsRouter);
app.use("/api/chats", requireAuth, chatsRouter);

app.use((_req, res) => {
  res.status(404).json({ error: "Not found" });
});

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error("[http] unhandled error:", err);
  if (res.headersSent) return void res.end();
  res.status(500).json({ error: "Something went wrong. Please try again." });
});
