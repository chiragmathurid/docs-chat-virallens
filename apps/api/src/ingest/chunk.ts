import type { ExtractedPage, Unit } from "./extract.js";

export interface Chunk {
  page: number | null;
  /** One unit per line. Each line becomes one citable block when sent to the model. */
  lines: string[];
  /** Nearest preceding heading, used only to enrich the embedding. */
  heading: string | null;
}

const TARGET_CHARS = 1200;

/**
 * Packs units into ~1200-character chunks.
 * - Chunks never cross a page boundary, so every citation maps to exactly one page.
 * - A chunk that starts mid-table repeats the table's header row, so a row like
 *   "Q3 | 1,200 | 4.5%" is never retrieved without its column names, including when the
 *   table continues onto a new page.
 * - Consecutive prose chunks overlap by one sentence to keep context across the cut.
 */
export function chunkPages(pages: ExtractedPage[]): Chunk[] {
  const chunks: Chunk[] = [];
  let heading: string | null = null;
  // tableId → header row text. Kept across pages: a table can continue onto the next page.
  const headers = new Map<number, string>();

  for (const { page, units } of pages) {
    let lines: string[] = [];
    let size = 0;
    let chunkHeading = heading;

    const flush = () => {
      if (lines.some((l) => l.trim())) chunks.push({ page, lines, heading: chunkHeading });
      lines = [];
      size = 0;
      chunkHeading = heading;
    };

    let prev: Unit | null = null;
    for (const unit of units) {
      if (unit.kind === "row" && unit.isHeader) headers.set(unit.tableId, unit.text);
      if (unit.kind === "heading") {
        // Start a fresh chunk at a heading when the current one has real content.
        if (size > TARGET_CHARS / 3) flush();
        heading = unit.text;
        if (lines.length === 0) chunkHeading = heading;
      }

      if (size + unit.text.length > TARGET_CHARS && lines.length > 0) {
        const overlap = prev?.kind === "text" && unit.kind === "text" ? prev.text : null;
        flush();
        if (overlap) {
          lines.push(overlap);
          size += overlap.length;
        }
        if (unit.kind === "row" && !unit.isHeader) {
          const header = headers.get(unit.tableId);
          if (header) {
            lines.push(header);
            size += header.length;
          }
        }
      }
      // A page that opens mid-table (continued from the previous page) gets the header too.
      if (lines.length === 0 && unit.kind === "row" && !unit.isHeader) {
        const header = headers.get(unit.tableId);
        if (header) {
          lines.push(header);
          size += header.length;
        }
      }
      lines.push(unit.text);
      size += unit.text.length;
      prev = unit;
    }
    flush();
  }
  return chunks;
}

/** Text that gets embedded: title and section give the vector context the chunk lacks. */
export function embeddingText(title: string, chunk: Chunk): string {
  return [title, chunk.heading, chunk.lines.join("\n")].filter(Boolean).join("\n");
}
