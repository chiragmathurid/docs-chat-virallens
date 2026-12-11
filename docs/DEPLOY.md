# Deploying

Three free services:

| Piece | Service | Plan |
|---|---|---|
| Database (Postgres + pgvector) | Neon | Free |
| API (`apps/api`) | Render, from `render.yaml` | Free (512 MB, sleeps after 15 min idle) |
| Web app (`apps/web`) | Vercel | Hobby (free) |

The browser only talks to the Vercel site; Next.js forwards `/api/*` to the Render API
(`API_URL`), so the session cookie stays first-party.

## 1. Database (Neon)

1. Create a project at neon.tech (Postgres 17 or newer, any region close to the Render region).
2. Copy the **connection string** (it ends in `?sslmode=require`). Keep it out of the repo and chat.
   The API creates the `vector` extension and all tables on its first start.

## 2. API (Render)

1. render.com → **New → Blueprint** → connect GitHub and pick this repository. Render reads `render.yaml`.
2. When prompted, paste `DATABASE_URL` (the Neon string) and `ANTHROPIC_API_KEY`.
   `JWT_SECRET` is generated for you.
3. Deploy. The build compiles TypeScript and downloads the embedding model (a few minutes).
4. Copy the service URL, e.g. `https://sourced-api.onrender.com`, and check
   `https://<that URL>/api/health` returns `{"ok":true}`.

## 3. Web app (Vercel)

From `apps/web`, with the Vercel CLI signed in:

```bash
vercel deploy --prod --yes \
  --build-env API_URL=https://sourced-api.onrender.com \
  --env API_URL=https://sourced-api.onrender.com
```

`API_URL` is read at build time (the rewrite is compiled in), so redeploy the web app if the API
URL changes.

## How the free plan's sleep is handled

The API sleeps after 15 minutes without traffic and takes up to a minute to wake. Every page of
the web app pings `/api/health` as soon as it loads, so the API starts booting while the visitor
reads the landing page. If someone signs in before it's up, the button shows
"Starting the server…" and signs them in when it answers; the workspace shows the same message
instead of signing them out.

Memory: peak usage ingesting a 150-page PDF is about 380 MB (single-threaded embeddings without
the ONNX memory arena, batches of 4, a 256 MB JS heap cap, and compiled JavaScript instead of tsx).

## Troubleshooting

- **401 on every request after signing in:** in production the cookie is `Secure`, so the site
  must be served over HTTPS (Vercel and Render URLs are).
- **Upload stuck on "Processing":** check the Render logs. A restart re-queues pending uploads.
  On the free plan a large PDF takes longer to read (the instance has a fraction of a CPU).
- **`extension "vector" is not available`:** the database doesn't ship pgvector; use Neon.
