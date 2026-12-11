/**
 * Turns an uploaded file into pages of "units". A unit is the smallest citable piece:
 * a sentence of prose, or one row of a table. Citations point at units, so the quote
 * a user sees is a whole sentence or a whole table row, never a fragment.
 */
import mammoth from "mammoth";
import { extractTextItems } from "unpdf";

export type Unit =
  | { kind: "text"; text: string }
  | { kind: "heading"; text: string }
  // tableId groups rows of one table on one page; header is the table's first row.
  | { kind: "row"; text: string; tableId: number; isHeader: boolean };

export interface ExtractedPage {
  page: number | null; // null for formats without pages (DOCX, TXT)
  units: Unit[];
}

export interface Extraction {
  pages: ExtractedPage[];
  pageCount: number | null;
  warnings: string[];
}

export const SUPPORTED_TYPES: Record<string, string> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "text/plain": "txt",
  "text/markdown": "md",
};

export function detectKind(filename: string, mime: string): string | null {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (["pdf", "docx", "txt", "md"].includes(ext)) return ext;
  return SUPPORTED_TYPES[mime] ?? null;
}

export async function extract(data: Buffer, kind: string): Promise<Extraction> {
  switch (kind) {
    case "pdf":
      return extractPdf(data);
    case "docx":
      return extractDocx(data);
    case "txt":
    case "md":
      return extractPlain(data.toString("utf8"));
    default:
      throw new Error(`Unsupported file type: ${kind}`);
  }
}

// ---------------------------------------------------------------- PDF

interface Item {
  str: string;
  x: number;
  y: number;
  width: number;
  fontSize: number;
}

interface Cell {
  text: string;
  x: number; // left edge
}

interface Line {
  y: number;
  fontSize: number;
  cells: Cell[]; // text runs separated by wide horizontal gaps
}

/** A table that ended at the bottom of a page, so the next page can continue it. */
interface OpenTable {
  tableId: number;
  columns: number;
}

async function extractPdf(data: Buffer): Promise<Extraction> {
  const { totalPages, items } = await extractTextItems(new Uint8Array(data));
  const warnings: string[] = [];
  const emptyPages: number[] = [];
  const pages: ExtractedPage[] = [];
  const state = { nextTableId: 1, open: null as OpenTable | null };

  items.forEach((pageItems, i) => {
    const pageNo = i + 1;
    const lines = buildLines(
      pageItems
        .filter((it) => it.str.trim().length > 0)
        .map((it) => ({ str: it.str, x: it.x, y: it.y, width: it.width, fontSize: it.fontSize || 10 })),
    );
    const charCount = lines.reduce((n, l) => n + l.cells.reduce((m, c) => m + c.text.length, 0), 0);
    if (charCount < 20) {
      emptyPages.push(pageNo);
      state.open = null;
      return;
    }
    pages.push({ page: pageNo, units: linesToUnits(lines, state) });
  });

  if (emptyPages.length === totalPages) {
    throw new Error(
      "This PDF has no text layer (it looks scanned or image-only). Scanned documents need OCR, which this version doesn't support.",
    );
  }
  if (emptyPages.length > 0) {
    warnings.push(
      `${emptyPages.length} page(s) had no extractable text and can't be searched (likely scanned images or blank): ${formatPageList(emptyPages)}.`,
    );
  }
  return { pages, pageCount: totalPages, warnings };
}

function formatPageList(pages: number[]): string {
  const shown = pages.slice(0, 15).join(", ");
  return pages.length > 15 ? `${shown} and ${pages.length - 15} more` : shown;
}

/** Group positioned text items into visual lines, splitting a line into cells at wide gaps. */
function buildLines(items: Item[]): Line[] {
  // PDF y grows upward: sort top-to-bottom, then left-to-right.
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: Item[][] = [];
  for (const it of sorted) {
    const row = rows[rows.length - 1];
    const tolerance = Math.max(2, it.fontSize * 0.45);
    if (row && Math.abs(row[0]!.y - it.y) <= tolerance) row.push(it);
    else rows.push([it]);
  }

  return rows.map((row) => {
    row.sort((a, b) => a.x - b.x);
    const fontSize = Math.max(...row.map((r) => r.fontSize));
    const cells: Cell[] = [];
    let current: Cell | null = null;
    let prevEnd = 0;
    for (const it of row) {
      const gap = it.x - prevEnd;
      // Word spacing is ~0.25em; a gap over ~0.6em separates table columns.
      if (!current || gap > it.fontSize * 0.6) {
        if (current) cells.push(current);
        current = { text: it.str, x: it.x };
      } else if (gap > it.fontSize * 0.12 && !current.text.endsWith(" ") && !it.str.startsWith(" ")) {
        current.text += " " + it.str;
      } else {
        current.text += it.str; // ligature fragments ("Paci" + "fi" + "c") join without a space
      }
      prevEnd = it.x + it.width;
    }
    if (current) cells.push(current);
    // A bullet glyph set apart from its text is list markup, not a table column.
    if (cells.length > 1 && BULLET.test(cells[0]!.text)) {
      const [, ...rest] = cells;
      cells.length = 0;
      cells.push({ text: rest.map((c) => c.text).join(" "), x: rest[0]!.x });
    }
    return {
      y: row[0]!.y,
      fontSize,
      cells: cells.map((c) => ({ ...c, text: collapseSpaces(c.text) })).filter((c) => c.text),
    };
  });
}

const BULLET = /^(?:[•●▪◦‣∙·○■□–\-*]|\(?\d{1,2}[.)]|\(?[a-z][.)]|\(?[ivx]{1,4}\))$/;

function collapseSpaces(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function startsTable(line: Line): boolean {
  if (line.cells.length >= 3) return true;
  // Two cells: a label/value row ("Total  $1,200") rather than two prose columns.
  return line.cells.length === 2 && line.cells.every((c) => c.text.length <= 40);
}

/** Cluster cell left edges into column anchors. */
function columnAnchors(lines: Line[]): number[] {
  const xs = lines.flatMap((l) => l.cells.map((c) => c.x)).sort((a, b) => a - b);
  const tol = (lines[0]?.fontSize ?? 10) * 0.8;
  const anchors: number[] = [];
  for (const x of xs) {
    const last = anchors[anchors.length - 1];
    if (last === undefined || x - last > tol) anchors.push(x);
  }
  return anchors;
}

function nearestAnchor(anchors: number[], x: number): number {
  let best = 0;
  for (let i = 0; i < anchors.length; i++) if (Math.abs(anchors[i]! - x) < Math.abs(anchors[best]! - x)) best = i;
  return best;
}

function alignsTo(anchors: number[], line: Line, tol: number): boolean {
  return line.cells.every((c) => anchors.some((a) => Math.abs(a - c.x) <= tol));
}

/**
 * Finds the line index where a table starting at `start` ends (exclusive).
 * A table continues through lines that look like rows, plus wrapped-cell continuation
 * lines: tightly spaced lines whose cells start at the table's column edges.
 */
function tableEnd(lines: Line[], start: number, margin: number): number {
  let end = start + 1;
  while (end < lines.length) {
    const line = lines[end]!;
    const prev = lines[end - 1]!;
    const anchors = columnAnchors(lines.slice(start, end));
    const tol = line.fontSize * 0.8;
    const tight = prev.y - line.y <= line.fontSize * 1.35;
    const rowLike = line.cells.length >= 2 && (startsTable(line) || alignsTo(anchors, line, tol));
    const continuation = line.cells.length >= 1 && tight && alignsTo(anchors, line, tol);
    // A row whose first cell is vertically centred starts with a lone cell in a later column.
    const laterColumn =
      line.cells.length === 1 && anchors.slice(1).some((a) => Math.abs(a - line.cells[0]!.x) <= tol) &&
      line.cells[0]!.x > anchors[0]! + tol;
    // Cells sit inside the table's borders, indented from the page's prose margin.
    const indented = line.cells[0]!.x > margin + line.fontSize * 0.4 && prev.y - line.y <= line.fontSize * 3;
    if (!rowLike && !continuation && !laterColumn && !indented) break;
    end++;
  }
  return end;
}

/**
 * Merges a table's visual lines into logical rows. Rows are told apart from wrapped
 * lines by vertical spacing: lines inside a wrapped cell sit closer together than rows.
 */
function tableRows(lines: Line[]): string[][] {
  // Header cells are often centred, so take column edges from the body rows when there are any.
  const anchors = columnAnchors(lines.length > 2 ? lines.slice(1) : lines);
  const deltas = lines.slice(1).map((l, i) => lines[i]!.y - l.y);
  const minDelta = Math.min(...deltas);
  const maxDelta = Math.max(...deltas);
  const hasWraps = maxDelta > minDelta * 1.3;
  // Gaps up to ~1.5 line heights are wrapped lines inside a row; bigger gaps start a new row.
  const fontSize = lines[0]?.fontSize ?? 10;
  const rowGap = Math.max(minDelta * 1.2, Math.min(fontSize * 1.5, maxDelta * 0.9));
  const rows: string[][] = [];
  lines.forEach((line, i) => {
    const newRow = i === 0 || !hasWraps || deltas[i - 1]! > rowGap;
    if (newRow) rows.push(anchors.map(() => ""));
    const row = rows[rows.length - 1]!;
    for (const cell of line.cells) {
      const col = nearestAnchor(anchors, cell.x);
      row[col] = row[col] ? `${row[col]} ${cell.text}` : cell.text;
    }
  });
  // Drop columns that are empty in every row.
  const keep = anchors.map((_, c) => rows.some((r) => r[c]));
  return rows.map((r) => r.filter((_, c) => keep[c]));
}

/**
 * Converts a page's lines into units: table rows (cells joined with " | ") and prose
 * sentences. A table that begins at the very top of a page with the same number of
 * columns as a table that ended the previous page is treated as its continuation, so
 * its rows keep the original header.
 */
function linesToUnits(lines: Line[], state: { nextTableId: number; open: OpenTable | null }): Unit[] {
  const units: Unit[] = [];
  const sizes = lines.map((l) => l.fontSize).sort((a, b) => a - b);
  const bodySize = sizes[Math.floor(sizes.length / 2)] ?? 10;
  let paragraph = "";
  let prevY: number | null = null;
  let endedWithTable = false;

  const flushParagraph = () => {
    for (const s of splitSentences(paragraph)) units.push({ kind: "text", text: s });
    paragraph = "";
  };

  // The prose margin: the most common left edge of lines on the page.
  const edgeCounts = new Map<number, number>();
  for (const l of lines) {
    const x = Math.round(l.cells[0]!.x);
    edgeCounts.set(x, (edgeCounts.get(x) ?? 0) + 1);
  }
  const margin = [...edgeCounts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? 0;

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const end = startsTable(line) ? tableEnd(lines, i, margin) : i + 1;
    const rows = startsTable(line) ? tableRows(lines.slice(i, end)) : [];
    // A page that opens with rows shaped like the table that closed the previous page continues it.
    const continues = i === 0 && state.open !== null && rows.length > 0 && state.open.columns === rows[0]!.length;
    if (rows.length >= 2 || continues) {
      flushParagraph();
      const tableId = continues ? state.open!.tableId : state.nextTableId++;
      rows.forEach((cells, r) => {
        units.push({ kind: "row", text: cells.join(" | "), tableId, isHeader: !continues && r === 0 });
      });
      state.open = { tableId, columns: rows[0]!.length };
      endedWithTable = end === lines.length;
      prevY = lines[end - 1]!.y;
      i = end;
      continue;
    }

    endedWithTable = false;
    const text = line.cells.map((c) => c.text).join(" ");
    const isHeading = line.fontSize >= bodySize * 1.15 && text.length < 120 && !/[.,;:]$/.test(text);
    const bigGap = prevY !== null && prevY - line.y > line.fontSize * 1.8;
    if (isHeading) {
      flushParagraph();
      units.push({ kind: "heading", text });
    } else {
      if (bigGap) flushParagraph();
      paragraph = joinLine(paragraph, text);
    }
    prevY = line.y;
    i++;
  }
  flushParagraph();
  if (!endedWithTable) state.open = null;
  return units;
}

function joinLine(paragraph: string, line: string): string {
  if (!paragraph) return line;
  // Re-join words hyphenated across a line break: "agree-" + "ment" → "agreement".
  if (/[a-z]-$/.test(paragraph) && /^[a-z]/.test(line)) return paragraph.slice(0, -1) + line;
  return `${paragraph} ${line}`;
}

const MAX_SENTENCE = 600;

export function splitSentences(text: string): string[] {
  const clean = collapseSpaces(text);
  if (!clean) return [];
  // Split after . ! ? when followed by a capital, digit, quote or bracket.
  // Avoid splitting on common abbreviations and section numbers like "Sec. 4".
  const parts = clean
    .split(/(?<=[.!?])\s+(?=["'(\[]?[A-Z0-9])/)
    .reduce<string[]>((acc, part) => {
      const prev = acc[acc.length - 1];
      const abbreviation = /\b(?:e\.g|i\.e|etc|vs|No|Sec|Art|Inc|Ltd|Co|Mr|Mrs|Ms|Dr|St|approx|Fig)\.$/i;
      if (prev && (abbreviation.test(prev) || /^(?:\d+\.)+$/.test(prev))) {
        acc[acc.length - 1] = `${prev} ${part}`;
      } else acc.push(part);
      return acc;
    }, []);
  // Hard-wrap very long "sentences" (lists without punctuation) so a citation stays readable.
  return parts.flatMap((p) => {
    if (p.length <= MAX_SENTENCE) return [p];
    const out: string[] = [];
    let rest = p;
    while (rest.length > MAX_SENTENCE) {
      const cut = rest.lastIndexOf(" ", MAX_SENTENCE);
      const at = cut > MAX_SENTENCE / 2 ? cut : MAX_SENTENCE;
      out.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    if (rest) out.push(rest);
    return out;
  });
}

// ---------------------------------------------------------------- DOCX

async function extractDocx(data: Buffer): Promise<Extraction> {
  // HTML keeps table structure, which extractRawText flattens away.
  const { value: html } = await mammoth.convertToHtml({ buffer: data });
  const units: Unit[] = [];
  let tableId = 0;
  const blockRe = /<table[\s\S]*?<\/table>|<(h[1-6]|p|li)[^>]*>([\s\S]*?)<\/\1>/g;
  for (const match of html.matchAll(blockRe)) {
    if (match[0].startsWith("<table")) {
      tableId++;
      const rows = [...match[0].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)];
      rows.forEach((row, i) => {
        const cells = [...row[1]!.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((c) => htmlToText(c[1]!));
        if (cells.some(Boolean)) units.push({ kind: "row", text: cells.join(" | "), tableId, isHeader: i === 0 });
      });
    } else if (match[1]!.startsWith("h")) {
      const t = htmlToText(match[2]!);
      if (t) units.push({ kind: "heading", text: t });
    } else {
      for (const s of splitSentences(htmlToText(match[2]!))) units.push({ kind: "text", text: s });
    }
  }
  if (units.length === 0) throw new Error("No text found in this document.");
  return { pages: [{ page: null, units }], pageCount: null, warnings: [] };
}

function htmlToText(html: string): string {
  return collapseSpaces(
    html
      .replace(/<br\s*\/?>/g, " ")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'"),
  );
}

// ---------------------------------------------------------------- TXT / Markdown

function extractPlain(text: string): Extraction {
  const units: Unit[] = [];
  let tableId = 0;
  let inTable = false;
  for (const block of text.replace(/\r\n/g, "\n").split(/\n\s*\n/)) {
    const lines = block.trim().split("\n");
    if (!lines[0]) continue;
    const isMdTable = lines.length >= 2 && lines.every((l) => l.trim().startsWith("|"));
    if (isMdTable) {
      tableId++;
      inTable = false;
      for (const l of lines) {
        if (/^\s*\|?[\s:|-]+\|?\s*$/.test(l)) continue; // separator row |---|---|
        const cells = l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
        units.push({ kind: "row", text: cells.join(" | "), tableId, isHeader: !inTable });
        inTable = true;
      }
      continue;
    }
    const heading = block.match(/^#{1,6}\s+(.+)$/m);
    if (heading && lines.length === 1) {
      units.push({ kind: "heading", text: heading[1]!.trim() });
      continue;
    }
    for (const s of splitSentences(block)) units.push({ kind: "text", text: s });
  }
  if (units.length === 0) throw new Error("This file is empty.");
  return { pages: [{ page: null, units }], pageCount: null, warnings: [] };
}
