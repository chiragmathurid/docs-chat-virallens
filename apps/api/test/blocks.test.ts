import assert from "node:assert/strict";
import { it } from "node:test";
import { toBlocks } from "../src/llm.js";

it("gives the model self-describing table rows but keeps the original row for the user", () => {
  const blocks = toBlocks(
    ["Q3 2025 revenue", "Region | Revenue (USD thousands) | Growth YoY", "Europe | 1,640 | 5.4%", "Prose stays as is."].join("\n"),
  );
  assert.equal(blocks[0]!.text, "Q3 2025 revenue");
  assert.equal(blocks[1]!.text, "Q3 2025 revenue: table columns: Region, Revenue (USD thousands), Growth YoY");
  assert.equal(blocks[2]!.text, "Q3 2025 revenue: Region: Europe; Revenue (USD thousands): 1,640; Growth YoY: 5.4%");
  assert.deepEqual(blocks[2]!.source, {
    citedText: "Europe | 1,640 | 5.4%",
    tableHeader: "Region | Revenue (USD thousands) | Growth YoY",
    tableCaption: "Q3 2025 revenue",
  });
  assert.deepEqual(blocks[3]!.source, { citedText: "Prose stays as is." });
});
