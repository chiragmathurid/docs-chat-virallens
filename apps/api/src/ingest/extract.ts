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

interface Line {
  y: number;
  fontSize: number;
  cells: string[]; // text runs separated by wide horizontal gaps
}

async function extractPdf(data: Buffer): Promise<Extraction> {
  const { totalPages, items } = await extractTextItems(new Uint8Array(data));
  const warnings: string[] = [];
  const emptyPages: number[] = [];
  const pages: ExtractedPage[] = [];
  let tableCounter = 0;

  items.forEach((pageItems, i) => {
    const pageNo = i + 1;
    const lines = buildLines(
      pageItems
        .filter((it) => it.str.trim().length > 0)
        .map((it) => ({ str: it.str, x: it.x, y: it.y, width: it.width, fontSize: it.fontSize || 10 })),
    );
    const charCount = lines.reduce((n, l) => n + l.cells.join("").length, 0);
    if (charCount < 20) {
      emptyPages.push(pageNo);
      return;
    }
    const { units, tables } = linesToUnits(lines, tableCounter);
    tableCounter += tables;
    pages.push({ page: pageNo, units });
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
    const cells: string[] = [];
    let current = "";
    let prevEnd: number | null = null;
    for (const it of row) {
      const gap = prevEnd === null ? 0 : it.x - prevEnd;
      if (prevEnd !== null && gap > Math.max(it.fontSize * 1.2, 8)) {
        cells.push(current.trim());
        current = it.str;
      } else if (prevEnd !== null && gap > it.fontSize * 0.12 && !current.endsWith(" ") && !it.str.startsWith(" ")) {
        current += " " + it.str;
      } else {
        current += it.str;
      }
      prevEnd = it.x + it.width;
    }
    cells.push(current.trim());
    return { y: row[0]!.y, fontSize, cells: cells.filter(Boolean).map(collapseSpaces) };
  });
}

function collapseSpaces(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function isTableRow(line: Line): boolean {
  if (line.cells.length >= 3) return true;
  // Two cells: a label/value row ("Total  $1,200") rather than two prose columns.
  return line.cells.length === 2 && line.cells.every((c) => c.length <= 40);
}

/**
 * Converts lines into units. Runs of 2+ table-like lines become table rows (cells joined
 * with " | "); everything else is merged into paragraphs and split into sentences.
 */
function linesToUnits(lines: Line[], tableIdStart: number): { units: Unit[]; tables: number } {
  const units: Unit[] = [];
  const sizes = lines.map((l) => l.fontSize).sort((a, b) => a - b);
  const bodySize = sizes[Math.floor(sizes.length / 2)] ?? 10;
  let tables = 0;
  let paragraph = "";
  let prevY: number | null = null;

  const flushParagraph = () => {
    for (const s of splitSentences(paragraph)) units.push({ kind: "text", text: s });
    paragraph = "";
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const tableLike = isTableRow(line);
    const nextTableLike = i + 1 < lines.length && isTableRow(lines[i + 1]!);
    const prevTableLike = i > 0 && isTableRow(lines[i - 1]!);

    if (tableLike && (nextTableLike || prevTableLike)) {
      flushParagraph();
      const startsTable = !prevTableLike;
      if (startsTable) tables++;
      units.push({
        kind: "row",
        text: line.cells.join(" | "),
        tableId: tableIdStart + tables,
        isHeader: startsTable,
      });
      prevY = line.y;
      continue;
    }

    const text = line.cells.join(" ");
    const isHeading = line.fontSize >= bodySize * 1.15 && text.length < 120 && !/[.,;]$/.test(text);
    const bigGap = prevY !== null && prevY - line.y > line.fontSize * 1.8;
    if (isHeading) {
      flushParagraph();
      units.push({ kind: "heading", text });
    } else {
      if (bigGap) flushParagraph();
      paragraph = joinLine(paragraph, text);
    }
    prevY = line.y;
  }
  flushParagraph();
  return { units, tables };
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
      if (prev && /\b(?:e\.g|i\.e|etc|vs|No|Sec|Art|Inc|Ltd|Co|Mr|Mrs|Ms|Dr|St|approx|Fig)\.$/i.test(prev)) {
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
    const lines = block.split("\n");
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
