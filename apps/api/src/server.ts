import { app } from "./app.js";
import { config } from "./config.js";
import { migrate } from "./db.js";
import { warmUpEmbeddings } from "./embeddings.js";
import { resumePending } from "./ingest/pipeline.js";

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
