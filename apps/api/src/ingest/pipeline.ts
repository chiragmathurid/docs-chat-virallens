/**
 * Processes an uploaded version in the background:
 * extract → chunk → embed → store → write the briefing → make it the current version.
 *
 * Versioning rule: once a new version is uploaded it IS the current version, even while
 * processing. Its document is excluded from answers until processing finishes, so an
 * answer can never come from the version the user just replaced. If processing fails, the
 * document stays excluded (we do NOT silently fall back to the old version) and the UI
 * tells the user to re-upload.
 */
import { pool, toVectorLiteral, tx } from "../db.js";
import { embedPassages } from "../embeddings.js";
import { writeBriefing } from "../llm.js";
import { chunkPages, embeddingText } from "./chunk.js";
import { detectKind, extract } from "./extract.js";

const queue: string[] = [];
let running = false;

export function enqueueVersion(versionId: string): void {
  queue.push(versionId);
  void drain();
}

/** Re-queue versions left mid-processing by a restart. */
export async function resumePending(): Promise<void> {
  const { rows } = await pool.query<{ id: string }>(
    "SELECT id FROM document_versions WHERE status = 'processing' ORDER BY created_at",
  );
  for (const row of rows) enqueueVersion(row.id);
}

async function drain(): Promise<void> {
  if (running) return;
  running = true;
  try {
    while (queue.length > 0) {
      const id = queue.shift()!;
      try {
        await processVersion(id);
      } catch (err) {
        console.error(`[ingest] version ${id} failed:`, err);
        await markFailed(id, err instanceof Error ? err.message : "Processing failed");
      }
    }
  } finally {
    running = false;
  }
}

interface VersionRow {
  id: string;
  document_id: string;
  user_id: string;
  filename: string;
  mime_type: string;
  file_data: Buffer;
  title: string;
}

async function processVersion(versionId: string): Promise<void> {
  const { rows } = await pool.query<VersionRow>(
    `SELECT v.id, v.document_id, v.user_id, v.filename, v.mime_type, v.file_data, d.title
       FROM document_versions v JOIN documents d ON d.id = v.document_id
      WHERE v.id = $1 AND v.status = 'processing'`,
    [versionId],
  );
  const version = rows[0];
  if (!version) return; // deleted while queued

  const kind = detectKind(version.filename, version.mime_type);
  if (!kind) throw new Error("Unsupported file type");

  const extraction = await extract(version.file_data, kind);
  const chunks = chunkPages(extraction.pages);
  if (chunks.length === 0) throw new Error("No searchable text found in this document.");
  const vectors = await embedPassages(chunks.map((c) => embeddingText(version.title, c)));

  // The briefing is helpful but not essential: a failure there must not block the document.
  let briefing: unknown = null;
  const warnings = [...extraction.warnings];
  try {
    if (process.env.DISABLE_BRIEFING !== "1") briefing = await writeBriefing(version.title, extraction.pages);
  } catch (err) {
    console.error(`[ingest] briefing failed for ${versionId}:`, err);
    warnings.push("The automatic briefing couldn't be generated for this document.");
  }

  await tx(async (client) => {
    // Bail out if the user deleted the document while we were working.
    const still = await client.query("SELECT 1 FROM document_versions WHERE id = $1 FOR UPDATE", [versionId]);
    if (still.rowCount === 0) return;

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i]!;
      await client.query(
        `INSERT INTO chunks (version_id, document_id, user_id, chunk_index, page, content, embedding)
         VALUES ($1, $2, $3, $4, $5, $6, $7::vector)`,
        [versionId, version.document_id, version.user_id, i, chunk.page, chunk.lines.join("\n"), toVectorLiteral(vectors[i]!)],
      );
    }
    await client.query(
      `UPDATE document_versions
          SET status = 'ready', page_count = $2, warnings = $3::jsonb, briefing = $4::jsonb, error = NULL
        WHERE id = $1`,
      [versionId, extraction.pageCount, JSON.stringify(warnings), briefing ? JSON.stringify(briefing) : null],
    );
  });
}

async function markFailed(versionId: string, message: string): Promise<void> {
  await pool.query("UPDATE document_versions SET status = 'failed', error = $2 WHERE id = $1", [
    versionId,
    message.slice(0, 500),
  ]);
}
