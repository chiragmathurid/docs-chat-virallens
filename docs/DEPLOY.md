# Deploying

The setup is a Neon database (Postgres with pgvector) and two Render web services from `render.yaml`. It takes about 20 minutes.

## 1. Database (Neon)

1. Create a free project at neon.tech (Postgres 17 or newer).
2. Copy the **connection string** (it ends in `?sslmode=require`).
   The app creates the `vector` extension and all tables itself on first start.

## 2. Push the repo to GitHub

```bash
git remote add origin git@github.com:<you>/<repo>.git
git push -u origin main
```

## 3. Render Blueprint

1. On render.com: **New → Blueprint** → pick the repo. Render reads `render.yaml`.
2. When prompted, set:
   - `sourced-api` → `DATABASE_URL` = the Neon connection string; `ANTHROPIC_API_KEY` = your key.
   - `sourced-web` → `API_URL` = the API's public URL, e.g. `https://sourced-api.onrender.com`
     (shown on the sourced-api page once it's created; if you don't have it yet, set it after the
     first deploy and **redeploy sourced-web**, because the value is read at build time).
3. Deploy. The API build downloads the embedding model, and the first deploy takes a few minutes.
4. Check `https://<api>/api/health` returns `{"ok":true}`, then open the web URL and sign up.

**Plan:** `render.yaml` uses the `starter` plan so the service doesn't sleep. On `free`,
the API sleeps after 15 minutes idle, so a reviewer's first click would wait about a minute.
The API needs about 512 MB of RAM (the in-process embedding model).

## Troubleshooting

- **401 on every request after signing in:** `NODE_ENV=production` makes the cookie `Secure`,
  so the web app must be served over HTTPS (Render URLs are).
- **Upload stuck on "Processing":** check the sourced-api logs. A restart re-queues pending uploads.
- **`extension "vector" is not available`:** the database doesn't ship pgvector; use Neon,
  or a Postgres with pgvector installed.
