/**
 * Embeddings run inside this process (bge-small-en-v1.5 via transformers.js, ONNX, 8-bit).
 * Document text never goes to a third-party embedding API: the only external
 * service that sees it is Claude, at question time.
 */
import { env, pipeline, type FeatureExtractionPipeline } from "@huggingface/transformers";

const MODEL = "Xenova/bge-small-en-v1.5";
export const EMBEDDING_DIMS = 384;
// bge models expect this instruction on queries (not on passages).
const QUERY_PREFIX = "Represent this sentence for searching relevant passages: ";

if (process.env.MODEL_CACHE_DIR) env.cacheDir = process.env.MODEL_CACHE_DIR;

let extractorPromise: Promise<FeatureExtractionPipeline> | null = null;

function extractor(): Promise<FeatureExtractionPipeline> {
  extractorPromise ??= pipeline("feature-extraction", MODEL, {
    dtype: "q8",
    // Small hosts (512 MB, a fraction of a CPU): one thread and no ONNX memory arena keep
    // peak memory ~100 MB lower, at no real cost in speed on a single shared core.
    session_options: { intraOpNumThreads: 1, interOpNumThreads: 1, enableCpuMemArena: false },
  }).catch((err) => {
    extractorPromise = null; // allow a retry on the next call
    throw err;
  }) as Promise<FeatureExtractionPipeline>;
  return extractorPromise;
}

/** Load the model at startup so the first upload or question isn't slow. */
export async function warmUpEmbeddings(): Promise<void> {
  await embed(["warm up"]);
}

async function embed(texts: string[]): Promise<number[][]> {
  const model = await extractor();
  const output = await model(texts, { pooling: "cls", normalize: true });
  return output.tolist() as number[][];
}

/**
 * One passage at a time, yielding to the event loop between them. Batching pads every text to
 * the longest in the batch, so on CPU it was slower overall (11.4 s vs 6.2 s for a 150-page PDF)
 * and blocked the server for up to ~200 ms per batch. On a 0.15-CPU host that stretched past the
 * platform's 5 s health check, which restarted the server mid-upload.
 */
export async function embedPassages(texts: string[]): Promise<number[][]> {
  const vectors: number[][] = [];
  for (const text of texts) {
    vectors.push(...(await embed([text])));
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return vectors;
}

export async function embedQuery(text: string): Promise<number[]> {
  const [vector] = await embed([QUERY_PREFIX + text]);
  return vector!;
}
