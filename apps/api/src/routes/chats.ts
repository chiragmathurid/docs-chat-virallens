import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { userIdOf } from "../auth.js";
import { config } from "../config.js";
import { pool } from "../db.js";
import { NOT_FOUND_TEXT, streamAnswer, type HistoryTurn, type Segment } from "../llm.js";
import { retrieve } from "../retrieval.js";

export const chatsRouter = Router();

const STALE_ANSWER_TEXT =
  "(Earlier answer omitted: it was based on a document version that has since been replaced. Do not rely on it.)";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

chatsRouter.get("/", async (req, res) => {
  const { rows } = await pool.query(
    "SELECT id, title, updated_at AS \"updatedAt\" FROM chats WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 100",
    [userIdOf(req)],
  );
  res.json({ chats: rows });
});

chatsRouter.post("/", async (req, res) => {
  const { rows } = await pool.query(
    "INSERT INTO chats (user_id, title) VALUES ($1, 'New chat') RETURNING id, title, updated_at AS \"updatedAt\"",
    [userIdOf(req)],
  );
  res.status(201).json({ chat: rows[0] });
});

chatsRouter.delete("/:id", async (req, res) => {
  if (!UUID.test(req.params.id)) return void res.status(404).json({ error: "Chat not found" });
  const { rowCount } = await pool.query("DELETE FROM chats WHERE id = $1 AND user_id = $2", [
    req.params.id,
    userIdOf(req),
  ]);
  if (!rowCount) return void res.status(404).json({ error: "Chat not found" });
  res.json({ ok: true });
});

interface MessageRow {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: string;
  segments: Segment[] | null;
  created_at: string;
}

chatsRouter.get("/:id", async (req, res) => {
  const userId = userIdOf(req);
  if (!UUID.test(req.params.id)) return void res.status(404).json({ error: "Chat not found" });
  const chat = await pool.query("SELECT id, title FROM chats WHERE id = $1 AND user_id = $2", [req.params.id, userId]);
  if (chat.rowCount === 0) return void res.status(404).json({ error: "Chat not found" });

  const [messages, current] = await Promise.all([
    pool.query<MessageRow>(
      "SELECT id, role, content, status, segments, created_at FROM messages WHERE chat_id = $1 AND user_id = $2 ORDER BY created_at",
      [req.params.id, userId],
    ),
    pool.query<{ id: string; current_version_id: string | null }>(
      "SELECT id, current_version_id FROM documents WHERE user_id = $1",
      [userId],
    ),
  ]);
  // Flag citations whose document has since been replaced by a newer version.
  const currentVersion = new Map(current.rows.map((d) => [d.id, d.current_version_id]));
  res.json({
    chat: chat.rows[0],
    messages: messages.rows.map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      status: m.status,
      createdAt: m.created_at,
      segments: (m.segments ?? []).map((s) => ({
        text: s.text,
        citations: s.citations.map((c) => ({ ...c, superseded: currentVersion.get(c.documentId) !== c.versionId })),
      })),
    })),
  });
});

const askLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: config.questionsPerHour,
  keyGenerator: (req) => userIdOf(req),
  message: { error: `You've reached the limit of ${config.questionsPerHour} questions per hour. Try again later.` },
});

const askBody = z.object({
  question: z.string().trim().min(1, "Ask a question").max(2000, "Questions can be at most 2,000 characters"),
  documentIds: z.array(z.string().regex(UUID)).max(100).optional(),
});

/**
 * Ask a question. Responds with Server-Sent Events:
 *   status   { stage: "searching" | "answering", sources?: number }
 *   segment  { index, text }          answer text, appended to segment[index]
 *   citation { index, citation }      a verified quote supporting segment[index]
 *   done     { message }              the stored assistant message (authoritative)
 *   error    { error }
 */
chatsRouter.post("/:id/messages", askLimiter, async (req, res) => {
  const userId = userIdOf(req);
  const chatId = req.params.id;
  if (!UUID.test(chatId)) return void res.status(404).json({ error: "Chat not found" });
  const parsed = askBody.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid input" });
  const { question, documentIds } = parsed.data;

  const chat = await pool.query("SELECT id FROM chats WHERE id = $1 AND user_id = $2", [chatId, userId]);
  if (chat.rowCount === 0) return void res.status(404).json({ error: "Chat not found" });

  // Earlier turns of this chat give the model conversational context (text only, no sources).
  // An earlier answer drawn from a version that is no longer current is NOT replayed:
  // its text would carry the old version's facts into the new answer.
  const prior = await pool.query<{ role: "user" | "assistant"; content: string; status: string; stale: boolean }>(
    `SELECT role, content, status, stale FROM (
       SELECT m.role, m.content, m.status, m.created_at,
              EXISTS (SELECT 1 FROM unnest(m.context_version_ids) AS vid
                       WHERE NOT EXISTS (SELECT 1 FROM documents d
                                          WHERE d.current_version_id = vid AND d.user_id = $2)) AS stale
         FROM messages m
        WHERE m.chat_id = $1 AND m.user_id = $2 ORDER BY m.created_at DESC LIMIT 8) t
      ORDER BY created_at`,
    [chatId, userId],
  );

  await pool.query(
    "INSERT INTO messages (chat_id, user_id, role, content) VALUES ($1, $2, 'user', $3)",
    [chatId, userId, question],
  );
  await pool.query(
    `UPDATE chats SET updated_at = now(),
            title = CASE WHEN title = 'New chat' THEN $3 ELSE title END
      WHERE id = $1 AND user_id = $2`,
    [chatId, userId, question.length > 60 ? `${question.slice(0, 57)}…` : question],
  );

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();
  const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  const abort = new AbortController();
  res.on("close", () => abort.abort());

  const save = async (status: string, content: string, segments: Segment[], contextVersionIds: string[]) => {
    const { rows } = await pool.query(
      `INSERT INTO messages (chat_id, user_id, role, content, status, segments, context_version_ids)
       VALUES ($1, $2, 'assistant', $3, $4, $5::jsonb, $6::uuid[])
       RETURNING id, role, content, status, created_at AS "createdAt"`,
      [chatId, userId, content, status, JSON.stringify(segments), contextVersionIds],
    );
    return {
      ...rows[0],
      segments: segments.map((s) => ({ ...s, citations: s.citations.map((c) => ({ ...c, superseded: false })) })),
    };
  };

  try {
    send("status", { stage: "searching" });
    const history: HistoryTurn[] = prior.rows
      .filter((m) => m.status !== "redacted" && m.status !== "error")
      .map((m) => ({
        role: m.role,
        content:
          m.role !== "assistant"
            ? m.content
            : m.stale
              ? STALE_ANSWER_TEXT
              : m.status === "not_found"
                ? NOT_FOUND_TEXT
                : m.content,
      }))
      .filter((m) => m.content.trim().length > 0);
    // Drop a dangling user turn so roles alternate (user, assistant, ...).
    while (history.length && history[0]!.role !== "user") history.shift();
    if (history.length && history[history.length - 1]!.role === "user") history.pop();

    // Follow-ups ("what about the second one?") need the previous question to retrieve well.
    const lastQuestion = [...history].reverse().find((h) => h.role === "user")?.content;
    const retrievalQuery = lastQuestion ? `${lastQuestion}\n${question}` : question;
    const retrieval = await retrieve(userId, retrievalQuery, documentIds?.length ? documentIds : null);

    if (retrieval.chunks.length === 0) {
      const ready = await pool.query(
        `SELECT 1 FROM documents d JOIN document_versions v ON v.id = d.current_version_id
          WHERE d.user_id = $1 AND v.status = 'ready' LIMIT 1`,
        [userId],
      );
      const content = ready.rowCount
        ? NOT_FOUND_TEXT
        : "You don't have any processed documents yet. Upload a document and wait for it to finish processing, then ask again.";
      send("done", { message: await save("not_found", content, [], []) });
      return void res.end();
    }

    // Nothing close in meaning and no shared keywords: don't spend a model call to say so.
    if (retrieval.bestSimilarity < config.minSimilarity && retrieval.keywordHits === 0) {
      send("done", { message: await save("not_found", NOT_FOUND_TEXT, [], []) });
      return void res.end();
    }

    const contextVersionIds = [...new Set(retrieval.chunks.map((c) => c.versionId))];
    send("status", { stage: "answering", sources: retrieval.chunks.length });
    const result = await streamAnswer(question, history, retrieval.chunks, (e) => send(e.type, e), abort.signal);

    if (result.status === "error") {
      send("done", {
        message: await save("error", "Sorry, I couldn't produce a reliable answer to that. Please try rephrasing.", [], contextVersionIds),
      });
    } else if (result.status === "not_found") {
      const content = [NOT_FOUND_TEXT, ...result.segments.map((s) => s.text)].join(" ").trim();
      const segments = result.segments.length ? [{ text: `${NOT_FOUND_TEXT} `, citations: [] }, ...result.segments] : [];
      send("done", { message: await save("not_found", content, segments, contextVersionIds) });
    } else {
      const content = result.segments.map((s) => s.text).join("");
      send("done", { message: await save("answered", content, result.segments, contextVersionIds) });
    }
    res.end();
  } catch (err) {
    if (abort.signal.aborted) return; // client went away
    console.error("[ask] failed:", err);
    send("error", { error: "Something went wrong while answering. Please try again." });
    res.end();
  }
});
