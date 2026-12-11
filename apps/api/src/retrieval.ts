/**
 * Hybrid retrieval: vector similarity + Postgres full-text search, fused with
 * Reciprocal Rank Fusion. Keyword search catches what embeddings miss in contracts and
 * reports: clause numbers, product codes, names, exact figures.
 *
 * Two invariants hold in every query here:
 *   1. Only rows belonging to the requesting user are visible (user_id filter on both
 *      chunks and documents).
 *   2. Only a document's CURRENT version, and only once it has finished processing.
 * Search is exact (no approximate index), so a user's results never depend on how
 * many chunks other users have. That's fine at this scale; see the README for the plan beyond it.
 */
import { config } from "./config.js";
import { pool, toVectorLiteral } from "./db.js";
import { embedQuery } from "./embeddings.js";

export interface RetrievedChunk {
  id: string;
  documentId: string;
  versionId: string;
  title: string;
  versionNo: number;
  page: number | null;
  content: string;
}

export interface RetrievalResult {
  chunks: RetrievedChunk[];
  bestSimilarity: number;
  keywordHits: number;
}

const CURRENT_CHUNKS = `
  SELECT c.id, c.document_id, c.version_id, c.page, c.content, c.embedding, c.tsv,
         d.title, v.version_no
    FROM chunks c
    JOIN documents d         ON d.id = c.document_id AND d.current_version_id = c.version_id
    JOIN document_versions v ON v.id = c.version_id AND v.status = 'ready'
   WHERE c.user_id = $1 AND d.user_id = $1
     AND ($2::uuid[] IS NULL OR d.id = ANY($2::uuid[]))`;

interface Row {
  id: string;
  document_id: string;
  version_id: string;
  page: number | null;
  content: string;
  title: string;
  version_no: number;
}

export async function retrieve(
  userId: string,
  query: string,
  documentIds: string[] | null,
): Promise<RetrievalResult> {
  const vector = toVectorLiteral(await embedQuery(query));
  const limit = config.retrievalCandidates;

  const [vec, kw] = await Promise.all([
    pool.query<Row & { similarity: number }>(
      `WITH cc AS (${CURRENT_CHUNKS})
       SELECT id, document_id, version_id, page, content, title, version_no,
              1 - (embedding <=> $3::vector) AS similarity
         FROM cc ORDER BY embedding <=> $3::vector LIMIT $4`,
      [userId, documentIds, vector, limit],
    ),
    // OR together the query's stemmed terms; ts_rank_cd rewards chunks matching more of them.
    pool.query<Row>(
      `WITH cc AS (${CURRENT_CHUNKS}),
            q AS (SELECT to_tsquery('simple', string_agg(quote_literal(lex), ' | ')) AS tsq
                    FROM unnest(tsvector_to_array(to_tsvector('english', $3))) AS lex)
       SELECT id, document_id, version_id, page, content, title, version_no
         FROM cc, q WHERE q.tsq IS NOT NULL AND cc.tsv @@ q.tsq
         ORDER BY ts_rank_cd(cc.tsv, q.tsq) DESC LIMIT $4`,
      [userId, documentIds, query, limit],
    ),
  ]);

  // Reciprocal Rank Fusion: score = Σ 1 / (60 + rank).
  const scores = new Map<string, { row: Row; score: number }>();
  const add = (rows: Row[]) =>
    rows.forEach((row, rank) => {
      const entry = scores.get(row.id) ?? { row, score: 0 };
      entry.score += 1 / (60 + rank + 1);
      scores.set(row.id, entry);
    });
  add(vec.rows);
  add(kw.rows);

  const chunks = [...scores.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, config.contextChunks)
    .map(({ row }) => ({
      id: String(row.id),
      documentId: row.document_id,
      versionId: row.version_id,
      title: row.title,
      versionNo: row.version_no,
      page: row.page,
      content: row.content,
    }));

  return {
    chunks,
    bestSimilarity: vec.rows[0]?.similarity ?? 0,
    keywordHits: kw.rows.length,
  };
}
