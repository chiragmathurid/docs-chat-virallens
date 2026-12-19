/**
 * Integration tests for the guarantees users asked for: privacy between accounts,
 * old versions never answering, and deletion removing everything derived from a document.
 * Runs against the DATABASE_URL Postgres. Briefings are disabled so no model calls are made.
 */
process.env.DISABLE_BRIEFING = "1";

import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { migrate, pool } from "../src/db.js";
import { retrieve } from "../src/retrieval.js";

let base = "";
const server = app.listen(0);

interface Session {
  id: string;
  cookie: string;
}

async function call(session: Session | null, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = {};
  if (session) headers.cookie = session.cookie;
  let payload: BodyInit | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(base + path, { method, headers, body: payload });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* binary file */
  }
  return { status: res.status, json, headers: res.headers };
}

async function signup(): Promise<Session> {
  const email = `test-${crypto.randomUUID()}@example.test`;
  const res = await fetch(base + "/api/auth/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "correct horse battery" }),
  });
  const json = (await res.json()) as { user: { id: string } };
  return { id: json.user.id, cookie: res.headers.get("set-cookie")!.split(";")[0]! };
}

async function upload(session: Session, name: string, text: string, documentId?: string) {
  const form = new FormData();
  if (documentId) form.append("documentId", documentId);
  form.append("file", new Blob([text], { type: "text/plain" }), name);
  return call(session, "POST", "/api/documents", form);
}

async function waitReady(session: Session, documentId: string) {
  for (let i = 0; i < 120; i++) {
    const { json } = await call(session, "GET", `/api/documents/${documentId}`);
    const current = json.document.versions.find((v: any) => v.isCurrent);
    if (current.status !== "processing") return current;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("document never finished processing");
}

const users: Session[] = [];

before(async () => {
  await migrate();
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  if (users.length) await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [users.map((u) => u.id)]);
  server.close();
  await pool.end();
});

describe("privacy between accounts", () => {
  it("never exposes one user's documents, files or passages to another", async () => {
    const alice = await signup();
    const bob = await signup();
    users.push(alice, bob);

    const up = await upload(alice, "salaries.txt", "The engineering salary band for level 3 is $120,000 to $140,000.");
    assert.equal(up.status, 201);
    const { documentId, versionId } = up.json;
    await waitReady(alice, documentId);

    assert.deepEqual((await call(bob, "GET", "/api/documents")).json.documents, []);
    assert.equal((await call(bob, "GET", `/api/documents/${documentId}`)).status, 404);
    assert.equal((await call(bob, "GET", `/api/documents/${documentId}/versions/${versionId}/file`)).status, 404);
    assert.equal((await call(bob, "DELETE", `/api/documents/${documentId}`)).status, 404);
    assert.equal((await upload(bob, "salaries.txt", "overwrite attempt", documentId)).status, 404);
    assert.equal((await call(null, "GET", "/api/documents")).status, 401);

    // Retrieval itself is scoped: Bob's search can't reach Alice's passages,
    // even when he passes her document id explicitly.
    assert.equal((await retrieve(bob.id, "engineering salary band", null)).chunks.length, 0);
    assert.equal((await retrieve(bob.id, "engineering salary band", [documentId])).chunks.length, 0);
    assert.ok((await retrieve(alice.id, "engineering salary band", null)).chunks.length > 0);

    // Alice's file is still intact after Bob's attempts.
    assert.equal((await call(alice, "GET", `/api/documents/${documentId}/versions/${versionId}/file`)).status, 200);
  });

  it("keeps chats private", async () => {
    const alice = await signup();
    const bob = await signup();
    users.push(alice, bob);
    const chat = (await call(alice, "POST", "/api/chats")).json.chat;
    assert.equal((await call(bob, "GET", `/api/chats/${chat.id}`)).status, 404);
    assert.equal((await call(bob, "POST", `/api/chats/${chat.id}/messages`, { question: "hi" })).status, 404);
    assert.equal((await call(bob, "DELETE", `/api/chats/${chat.id}`)).status, 404);
  });
});

describe("sessions", () => {
  /** Sends only the given cookies and returns the new ones the server set. */
  async function auth(method: string, path: string, cookies: Record<string, string>) {
    const res = await fetch(base + path, {
      method,
      redirect: "manual",
      headers: { cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ") },
    });
    const set = res.headers.getSetCookie();
    const value = (name: string) => set.find((c) => c.startsWith(`${name}=`))?.split(";")[0]!.slice(name.length + 1);
    return { status: res.status, location: res.headers.get("location"), set, access: value("access")!, refresh: value("refresh")! };
  }
  async function signIn() {
    const email = `test-${crypto.randomUUID()}@example.test`;
    const res = await fetch(base + "/api/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: "correct horse battery" }),
    });
    const id = ((await res.json()) as { user: { id: string } }).user.id;
    users.push({ id, cookie: "" });
    const [access, refresh] = res.headers.getSetCookie().map((c) => c.split(";")[0]!.split("=")[1]!);
    return { id, access: access!, refresh: refresh! };
  }
  const refresh = (token: string) => auth("POST", "/api/auth/refresh", { refresh: token });
  const me = async (access: string) => (await auth("GET", "/api/auth/me", { access })).status;
  /** Makes every token used so far look like it was used a minute ago, past the grace period. */
  const ageUsedTokens = (userId: string) =>
    pool.query(
      `UPDATE refresh_tokens SET used_at = used_at - interval '1 minute'
        WHERE session_id IN (SELECT id FROM sessions WHERE user_id = $1)`,
      [userId],
    );

  it("swaps a refresh token for new tokens that work", async () => {
    const s = await signIn();
    const next = await refresh(s.refresh);
    assert.equal(next.status, 200);
    assert.notEqual(next.refresh, s.refresh);
    assert.equal(await me(next.access), 200);
    assert.equal((await refresh(next.refresh)).status, 200);
    assert.ok(next.set.every((c) => /HttpOnly/i.test(c) && /SameSite=Lax/i.test(c)));
    assert.ok(next.set.find((c) => c.startsWith("refresh="))!.includes("Path=/api/auth"));
  });

  it("stores refresh tokens only as hashes", async () => {
    const s = await signIn();
    const { rows } = await pool.query(
      "SELECT t.* FROM refresh_tokens t JOIN sessions s ON s.id = t.session_id WHERE s.user_id = $1",
      [s.id],
    );
    assert.equal(rows.length, 1);
    assert.ok(!JSON.stringify(rows).includes(s.refresh));
  });

  it("ends the whole session when a used refresh token comes back", async () => {
    const s = await signIn();
    const next = await refresh(s.refresh);
    await ageUsedTokens(s.id);
    assert.equal((await refresh(s.refresh)).status, 401);
    assert.equal((await refresh(next.refresh)).status, 401, "the newest token is revoked too");
  });

  it("lets two tabs refresh at the same moment", async () => {
    const s = await signIn();
    const tabs = await Promise.all([refresh(s.refresh), refresh(s.refresh)]);
    assert.deepEqual(tabs.map((t) => t.status), [200, 200]);
    for (const t of tabs) assert.equal((await refresh(t.refresh)).status, 200);
  });

  it("never leaves a live token when reuse and rotation race", async () => {
    const s = await signIn();
    const next = await refresh(s.refresh);
    await ageUsedTokens(s.id);
    const results = await Promise.all([refresh(next.refresh), refresh(s.refresh), refresh(next.refresh)]);
    for (const r of results) if (r.status === 200) assert.equal((await refresh(r.refresh)).status, 401);
    assert.equal((await pool.query("SELECT 1 FROM sessions WHERE user_id = $1", [s.id])).rowCount, 0);
  });

  it("rejects expired refresh tokens", async () => {
    const s = await signIn();
    await pool.query(
      `UPDATE refresh_tokens SET expires_at = now() - interval '1 second'
        WHERE session_id IN (SELECT id FROM sessions WHERE user_id = $1)`,
      [s.id],
    );
    assert.equal((await refresh(s.refresh)).status, 401);
  });

  it("signing out revokes the refresh token, and only for that sign-in", async () => {
    const s = await signIn();
    const other = await signIn();
    assert.equal((await auth("POST", "/api/auth/logout", { refresh: s.refresh })).status, 200);
    assert.equal((await refresh(s.refresh)).status, 401);
    assert.equal((await refresh(other.refresh)).status, 200);
  });

  it("accepts only unexpired access tokens as access tokens", async () => {
    const s = await signIn();
    const secret = process.env.JWT_SECRET!;
    assert.equal(await me(jwt.sign({ sub: s.id, typ: "access" }, secret, { expiresIn: -1 })), 401);
    assert.equal(await me(jwt.sign({ sub: s.id }, secret, { expiresIn: "7d" })), 401, "a cookie from before refresh tokens");
    assert.equal(await me(s.refresh), 401);
  });

  it("refreshes a file link opened in a new tab, and redirects nowhere else", async () => {
    const s = await signIn();
    const id = crypto.randomUUID();
    const file = `/api/documents/${id}/versions/${id}/file`;
    // fetch() sets this header itself, so send the request the way a browser opens a link.
    const location = await new Promise<string | undefined>((resolve, reject) =>
      http
        .get(base + file, { headers: { "sec-fetch-mode": "navigate" } }, (res) => resolve(res.resume().headers.location))
        .on("error", reject),
    );
    assert.equal(location, `/api/auth/refresh?next=${encodeURIComponent(file)}`);
    assert.equal((await auth("GET", file, {})).status, 401, "the web app's own requests still get a 401");
    const back = await auth("GET", location!, { refresh: s.refresh });
    assert.equal(back.location, file);
    assert.equal(await me(back.access), 200);
    assert.equal((await auth("GET", location!, {})).location, "/login");
    for (const bad of ["https://evil.example", "//evil.example", `${file}/../../../x`, "/login"])
      assert.equal((await auth("GET", `/api/auth/refresh?next=${encodeURIComponent(bad)}`, { refresh: s.refresh })).status, 400);
  });
});

describe("versions", () => {
  it("stops using the old version the moment a new one is uploaded", async () => {
    const user = await signup();
    users.push(user);
    const v1 = await upload(user, "travel-policy.txt", "The daily meal allowance is $75.");
    await waitReady(user, v1.json.documentId);
    const before = await retrieve(user.id, "daily meal allowance", null);
    assert.ok(before.chunks.some((c) => c.content.includes("$75")));

    const v2 = await upload(user, "travel-policy.txt", "The daily meal allowance is $90.", v1.json.documentId);
    assert.equal(v2.json.versionNo, 2);
    // While v2 is processing, v1 must not answer.
    const during = await retrieve(user.id, "daily meal allowance", null);
    assert.ok(!during.chunks.some((c) => c.content.includes("$75")), "old version was searchable during processing");

    await waitReady(user, v1.json.documentId);
    const afterReady = await retrieve(user.id, "daily meal allowance", null);
    assert.ok(afterReady.chunks.some((c) => c.content.includes("$90")));
    assert.ok(!afterReady.chunks.some((c) => c.content.includes("$75")));
  });

  it("refuses to delete the current version on its own", async () => {
    const user = await signup();
    users.push(user);
    const up = await upload(user, "a.txt", "Alpha beta gamma delta.");
    await waitReady(user, up.json.documentId);
    const res = await call(user, "DELETE", `/api/documents/${up.json.documentId}/versions/${up.json.versionId}`);
    assert.equal(res.status, 409);
  });
});

describe("deletion", () => {
  it("removes the file, passages, and every answer that used the document", async () => {
    const user = await signup();
    users.push(user);
    const up = await upload(user, "contract.txt", "Either party may terminate with 60 days notice.");
    const { documentId, versionId } = up.json;
    await waitReady(user, documentId);

    // An answer that used this document, and one that didn't.
    const chat = (await call(user, "POST", "/api/chats")).json.chat;
    await pool.query(
      `INSERT INTO messages (chat_id, user_id, role, content, status, segments, context_version_ids)
       VALUES ($1, $2, 'assistant', 'Termination requires 60 days notice.', 'answered', '[]', $3::uuid[]),
              ($1, $2, 'assistant', 'Unrelated answer.', 'answered', '[]', '{}')`,
      [chat.id, user.id, [versionId]],
    );

    const del = await call(user, "DELETE", `/api/documents/${documentId}`);
    assert.equal(del.status, 200);
    assert.equal(del.json.redactedAnswers, 1);

    const counts = await pool.query(
      `SELECT (SELECT count(*) FROM documents WHERE id = $1)::int AS docs,
              (SELECT count(*) FROM document_versions WHERE document_id = $1)::int AS versions,
              (SELECT count(*) FROM chunks WHERE document_id = $1)::int AS chunks,
              (SELECT count(*) FROM messages WHERE user_id = $2 AND content ILIKE '%60 days%')::int AS leaked`,
      [documentId, user.id],
    );
    assert.deepEqual(counts.rows[0], { docs: 0, versions: 0, chunks: 0, leaked: 0 });

    const messages = (await call(user, "GET", `/api/chats/${chat.id}`)).json.messages;
    // The answer that used the document is redacted; the unrelated one is untouched.
    assert.deepEqual(messages.map((m: any) => m.status).sort(), ["answered", "redacted"]);
    assert.ok(messages.some((m: any) => m.content === "Unrelated answer."));
    assert.equal((await call(user, "GET", `/api/documents/${documentId}/versions/${versionId}/file`)).status, 404);
  });
});
