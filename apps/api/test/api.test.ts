/**
 * Integration tests for the guarantees users asked for: privacy between accounts,
 * old versions never answering, and deletion removing everything derived from a document.
 * Runs against the DATABASE_URL Postgres. Briefings are disabled so no model calls are made.
 */
process.env.DISABLE_BRIEFING = "1";

import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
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
