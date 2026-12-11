function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 4000),
  databaseUrl: required("DATABASE_URL"),
  jwtSecret: required("JWT_SECRET"),
  isProduction: process.env.NODE_ENV === "production",

  // Answers: Claude Sonnet 5.5, which handles citations, refusals and injected text well at half
  // the cost of Opus. Briefings: Claude Haiku 5.5, a one-off structured summary per upload.
  answerModel: "claude-sonnet-5-5",
  briefingModel: "claude-haiku-5-5",

  // Upload limits. Anyone can sign up, so per-user caps bound cost and abuse.
  maxUploadBytes: 25 * 1024 * 1024,
  maxDocumentsPerUser: 100,
  questionsPerHour: 60,

  // Retrieval
  retrievalCandidates: 40, // per method (vector, keyword) before fusion
  contextChunks: 10, // chunks sent to the model
  // Below this cosine similarity, with no keyword match either, we answer
  // "not found" without calling the model at all.
  minSimilarity: 0.45,

  // The document briefing reads at most this many characters of the document.
  summaryCharBudget: 200_000,
};
