import { Router } from "express";
import multer from "multer";
import type pg from "pg";
import { userIdOf } from "../auth.js";
import { config } from "../config.js";
import { pool, tx } from "../db.js";
import { detectKind } from "../ingest/extract.js";
import { enqueueVersion } from "../ingest/pipeline.js";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxUploadBytes, files: 1 },
});

export const documentsRouter = Router();

/** "Q3_Report__final.pdf" → "Q3 Report final", "services-agreement.pdf" → "services agreement" */
export function documentTitle(filename: string): string {
  let base = filename.replace(/\.[^.]+$/, "").replace(/[_\s]+/g, " ").trim();
  // "services-agreement" → "services agreement", but keep hyphens in "Q3 report - final".
  if (!base.includes(" ")) base = base.replace(/-+/g, " ").trim();
  return base || filename;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isUuid(v: unknown): v is string {
  return typeof v === "string" && UUID.test(v);
}

const VERSION_COLUMNS = `v.id, v.version_no, v.filename, v.size_bytes, v.status, v.error,
  v.page_count, v.warnings, v.created_at`;

documentsRouter.get("/", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT d.id, d.title, d.created_at, d.updated_at,
            json_build_object(
              'id', v.id, 'versionNo', v.version_no, 'filename', v.filename, 'status', v.status,
              'error', v.error, 'pageCount', v.page_count, 'warnings', v.warnings,
              'createdAt', v.created_at,
              'documentType', v.briefing->>'document_type',
              'summary', v.briefing->>'summary',
              'suggestedQuestions', coalesce(v.briefing->'suggested_questions', '[]'::jsonb),
              'hasEmbeddedInstructions',
                jsonb_array_length(coalesce(v.briefing->'embedded_instructions', '[]'::jsonb)) > 0
            ) AS current,
            (SELECT count(*)::int FROM document_versions WHERE document_id = d.id) AS version_count
       FROM documents d
       LEFT JOIN document_versions v ON v.id = d.current_version_id
      WHERE d.user_id = $1
      ORDER BY d.updated_at DESC`,
    [userIdOf(req)],
  );
  res.json({
    documents: rows.map((r) => ({
      id: r.id,
      title: r.title,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      current: r.current,
      versionCount: r.version_count,
    })),
  });
});

documentsRouter.get("/:id", async (req, res) => {
  const userId = userIdOf(req);
  if (!isUuid(req.params.id)) return void res.status(404).json({ error: "Document not found" });
  const doc = await pool.query(
    "SELECT id, title, current_version_id, created_at FROM documents WHERE id = $1 AND user_id = $2",
    [req.params.id, userId],
  );
  const d = doc.rows[0];
  if (!d) return void res.status(404).json({ error: "Document not found" });
  const versions = await pool.query(
    `SELECT ${VERSION_COLUMNS}, v.briefing FROM document_versions v
      WHERE v.document_id = $1 AND v.user_id = $2 ORDER BY v.version_no DESC`,
    [d.id, userId],
  );
  res.json({
    document: {
      id: d.id,
      title: d.title,
      currentVersionId: d.current_version_id,
      createdAt: d.created_at,
      versions: versions.rows.map((v) => ({
        id: v.id,
        versionNo: v.version_no,
        filename: v.filename,
        sizeBytes: v.size_bytes,
        status: v.status,
        error: v.error,
        pageCount: v.page_count,
        warnings: v.warnings,
        briefing: v.briefing,
        createdAt: v.created_at,
        isCurrent: v.id === d.current_version_id,
      })),
    },
  });
});

/**
 * Upload a new document, or (with documentId) a new version of an existing one.
 * The new version becomes current immediately; see ingest/pipeline.ts for why.
 */
documentsRouter.post("/", (req, res, next) => {
  upload.single("file")(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
      return void res.status(413).json({ error: `Files can be at most ${config.maxUploadBytes / 1024 / 1024} MB` });
    }
    if (err) return next(err);
    next();
  });
}, async (req, res) => {
  const userId = userIdOf(req);
  const file = req.file;
  if (!file) return void res.status(400).json({ error: "Choose a file to upload" });
  // Browsers send the filename as latin1; restore UTF-8 names like "Résumé.pdf".
  const filename = Buffer.from(file.originalname, "latin1").toString("utf8");
  const kind = detectKind(filename, file.mimetype);
  if (!kind) {
    return void res.status(415).json({ error: "Supported formats: PDF, DOCX, TXT and Markdown" });
  }
  if (kind === "pdf" && !file.buffer.subarray(0, 5).toString("latin1").startsWith("%PDF")) {
    return void res.status(415).json({ error: "This file doesn't look like a valid PDF" });
  }
  const replaceId: unknown = req.body?.documentId;
  if (replaceId !== undefined && replaceId !== "" && !isUuid(replaceId)) {
    return void res.status(400).json({ error: "Invalid document id" });
  }

  const result = await tx(async (client) => {
    let documentId: string;
    if (replaceId) {
      const owned = await client.query("SELECT id FROM documents WHERE id = $1 AND user_id = $2 FOR UPDATE", [
        replaceId,
        userId,
      ]);
      if (owned.rowCount === 0) return { error: 404 as const };
      documentId = replaceId as string;
    } else {
      const count = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM documents WHERE user_id = $1", [
        userId,
      ]);
      if ((count.rows[0]?.n ?? 0) >= config.maxDocumentsPerUser) return { error: 429 as const };
      const title = documentTitle(filename);
      const created = await client.query<{ id: string }>(
        "INSERT INTO documents (user_id, title) VALUES ($1, $2) RETURNING id",
        [userId, title],
      );
      documentId = created.rows[0]!.id;
    }
    const version = await client.query<{ id: string; version_no: number }>(
      `INSERT INTO document_versions (document_id, user_id, version_no, filename, mime_type, size_bytes, file_data)
       VALUES ($1, $2, (SELECT coalesce(max(version_no), 0) + 1 FROM document_versions WHERE document_id = $1),
               $3, $4, $5, $6)
       RETURNING id, version_no`,
      [documentId, userId, filename, file.mimetype || "application/octet-stream", file.size, file.buffer],
    );
    const v = version.rows[0]!;
    await client.query("UPDATE documents SET current_version_id = $1, updated_at = now() WHERE id = $2", [
      v.id,
      documentId,
    ]);
    return { documentId, versionId: v.id, versionNo: v.version_no };
  });

  if ("error" in result) {
    if (result.error === 404) return void res.status(404).json({ error: "Document not found" });
    return void res
      .status(429)
      .json({ error: `You can keep up to ${config.maxDocumentsPerUser} documents. Delete some to upload more.` });
  }
  enqueueVersion(result.versionId);
  res.status(201).json(result);
});

/** Serves the original file so a citation can open the source at the cited page. */
documentsRouter.get("/:id/versions/:versionId/file", async (req, res) => {
  if (!isUuid(req.params.id) || !isUuid(req.params.versionId)) return void res.status(404).end();
  const { rows } = await pool.query<{ filename: string; mime_type: string; file_data: Buffer }>(
    `SELECT filename, mime_type, file_data FROM document_versions
      WHERE id = $1 AND document_id = $2 AND user_id = $3`,
    [req.params.versionId, req.params.id, userIdOf(req)],
  );
  const v = rows[0];
  if (!v) return void res.status(404).json({ error: "File not found" });
  const isPdf = v.filename.toLowerCase().endsWith(".pdf");
  res.setHeader("Content-Type", isPdf ? "application/pdf" : v.mime_type);
  res.setHeader(
    "Content-Disposition",
    `${isPdf ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(v.filename)}`,
  );
  res.setHeader("Cache-Control", "private, no-store");
  res.send(v.file_data);
});

/**
 * Redact every answer that was generated with any of these versions in its context, cited
 * or not. "Anything taken from them" includes answers, so deleting a document removes them.
 */
async function redactAnswers(client: pg.PoolClient, userId: string, versionIds: string[]): Promise<number> {
  const { rowCount } = await client.query(
    `UPDATE messages SET content = '', segments = NULL, status = 'redacted', context_version_ids = '{}'
      WHERE user_id = $1 AND context_version_ids && $2::uuid[]`,
    [userId, versionIds],
  );
  return rowCount ?? 0;
}

documentsRouter.delete("/:id", async (req, res) => {
  const userId = userIdOf(req);
  if (!isUuid(req.params.id)) return void res.status(404).json({ error: "Document not found" });
  const result = await tx(async (client) => {
    const doc = await client.query("SELECT id FROM documents WHERE id = $1 AND user_id = $2 FOR UPDATE", [
      req.params.id,
      userId,
    ]);
    if (doc.rowCount === 0) return null;
    const versions = await client.query<{ id: string }>("SELECT id FROM document_versions WHERE document_id = $1", [
      req.params.id,
    ]);
    const redacted = await redactAnswers(client, userId, versions.rows.map((v) => v.id));
    // Cascades to every version (including the stored file), chunk and embedding.
    await client.query("DELETE FROM documents WHERE id = $1 AND user_id = $2", [req.params.id, userId]);
    return { redactedAnswers: redacted };
  });
  if (!result) return void res.status(404).json({ error: "Document not found" });
  res.json(result);
});

/** Delete one older version. The current version can only go by deleting the document. */
documentsRouter.delete("/:id/versions/:versionId", async (req, res) => {
  const userId = userIdOf(req);
  const { id, versionId } = req.params;
  if (!isUuid(id) || !isUuid(versionId)) return void res.status(404).json({ error: "Version not found" });
  const result = await tx(async (client) => {
    const doc = await client.query<{ current_version_id: string | null }>(
      "SELECT current_version_id FROM documents WHERE id = $1 AND user_id = $2 FOR UPDATE",
      [id, userId],
    );
    const d = doc.rows[0];
    if (!d) return { status: 404 };
    if (d.current_version_id === versionId) return { status: 409 };
    const del = await client.query("DELETE FROM document_versions WHERE id = $1 AND document_id = $2 AND user_id = $3", [
      versionId,
      id,
      userId,
    ]);
    if (del.rowCount === 0) return { status: 404 };
    const redacted = await redactAnswers(client, userId, [versionId]);
    return { status: 200, redactedAnswers: redacted };
  });
  if (result.status === 404) return void res.status(404).json({ error: "Version not found" });
  if (result.status === 409) {
    return void res.status(409).json({ error: "This is the current version. Delete the whole document instead." });
  }
  res.json({ redactedAnswers: result.redactedAnswers });
});
