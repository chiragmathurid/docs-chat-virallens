import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import { chunkPages } from "../src/ingest/chunk.js";
import { extract, splitSentences, type Unit } from "../src/ingest/extract.js";

const fixture = (name: string) => readFile(new URL(`./fixtures/${name}`, import.meta.url));
const rows = (units: Unit[]) => units.filter((u) => u.kind === "row").map((u) => u.text);

describe("PDF table reconstruction", () => {
  it("keeps header rows, including headers whose cells are close together", async () => {
    const { pages } = await extract(await fixture("annual-report.pdf"), "pdf");
    const page1 = pages.find((p) => p.page === 1)!;
    const header = page1.units.find((u) => u.kind === "row" && u.isHeader);
    assert.equal(header?.text, "Region | Revenue (USD thousands) | Growth YoY | Active customers (hundreds)");
    assert.ok(rows(page1.units).includes("Middle East & Africa | 2,509 | 7.1% | 30"));
  });

  it("merges wrapped cells into one row", async () => {
    const { pages } = await extract(await fixture("annual-report.pdf"), "pdf");
    const fees = rows(pages.find((p) => p.page === 3)!.units);
    assert.deepEqual(fees, [
      "Service | Fee | Conditions",
      "Standard shipping | $4.90 per parcel | Parcels up to 2 kg delivered within 5 business days to any address in the service area",
      "Express shipping | $12.50 per parcel | Next business day if ordered before 3pm local time; otherwise the second business day",
      "Early termination | 2 months of fees | Applies if the customer terminates within the first 12 months of the contract",
      "Late payment | 1.5% per month | Charged on invoices unpaid more than 30 days after the due date",
    ]);
  });

  it("keeps rows together when the label cell is vertically centred", async () => {
    const { pages } = await extract(await fixture("services-agreement.pdf"), "pdf");
    const table = rows(pages[0]!.units);
    assert.equal(table[0], "Term | Details");
    assert.ok(
      table.includes(
        "Notice period | Either party may terminate this Agreement upon sixty (60) days' prior written notice to the other party, delivered by registered post or email to the addresses listed in Schedule A",
      ),
    );
    assert.equal(table.length, 4);
  });

  it("does not turn bullet lists into tables", async () => {
    const { pages } = await extract(await fixture("services-agreement.pdf"), "pdf");
    const text = pages[0]!.units.filter((u) => u.kind === "text").map((u) => u.text);
    assert.ok(text.includes("Pay invoices within 30 days of the invoice date."));
  });

  it("repeats the header when a table continues onto the next page", async () => {
    const { pages } = await extract(await fixture("annual-report.pdf"), "pdf");
    const chunks = chunkPages(pages);
    const page5 = chunks.find((c) => c.page === 5)!;
    assert.equal(page5.lines[0], "Department | 2024 | 2025");
    assert.equal(page5.lines[1], "Community | 17 | 18");
  });

  it("never lets a chunk span two pages", async () => {
    const { pages } = await extract(await fixture("annual-report.pdf"), "pdf");
    for (const chunk of chunkPages(pages)) {
      const page = pages.find((p) => p.page === chunk.page)!;
      // Table headers may be repeated from an earlier page on purpose.
      const headers = pages.flatMap((p) => p.units).filter((u) => u.kind === "row" && u.isHeader).map((u) => u.text);
      const pageText = new Set([...page.units.map((u) => u.text), ...headers]);
      for (const line of chunk.lines) assert.ok(pageText.has(line), `"${line}" is not on page ${chunk.page}`);
    }
  });
});

describe("other formats", () => {
  it("reads markdown tables as rows with a header", async () => {
    const md = "# Prices\n\n| Plan | Price |\n|---|---|\n| Basic | $10 |\n| Pro | $30 |\n";
    const { pages } = await extract(Buffer.from(md), "md");
    assert.deepEqual(rows(pages[0]!.units), ["Plan | Price", "Basic | $10", "Pro | $30"]);
  });

  it("keeps DOCX tables as rows with a header", async () => {
    const { pages } = await extract(await fixture("pricing-policy.docx"), "docx");
    assert.deepEqual(rows(pages[0]!.units), [
      "Plan | Monthly price | Seats",
      "Starter | $29 | 3",
      "Team | $99 | 15",
      "Enterprise | Contact sales | Unlimited",
    ]);
  });

  it("rejects an empty text file", async () => {
    await assert.rejects(extract(Buffer.from("   \n\n"), "txt"));
  });
});

describe("splitSentences", () => {
  it("splits on sentence ends but not abbreviations or section numbers", () => {
    assert.deepEqual(splitSentences("See Sec. 4 for details. Fees are due e.g. monthly. 3. Headcount grew."), [
      "See Sec. 4 for details.",
      "Fees are due e.g. monthly.",
      "3. Headcount grew.",
    ]);
  });
});
