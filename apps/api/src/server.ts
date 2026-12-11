import cookieParser from "cookie-parser";
import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import { authRouter, requireAuth } from "./auth.js";
import { config } from "./config.js";
import { migrate } from "./db.js";
import { warmUpEmbeddings } from "./embeddings.js";
import { resumePending } from "./ingest/pipeline.js";
import { chatsRouter } from "./routes/chats.js";
import { documentsRouter } from "./routes/documents.js";

const app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(helmet());
app.use(express.json({ limit: "100kb" }));
app.use(cookieParser());

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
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

async function main() {
  await migrate();
  app.listen(config.port, () => console.log(`API listening on :${config.port}`));
  // Load the embedding model in the background so the first request isn't slow.
  warmUpEmbeddings()
    .then(() => console.log("Embedding model ready"))
    .catch((err) => console.error("Embedding model failed to load:", err));
  await resumePending();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
