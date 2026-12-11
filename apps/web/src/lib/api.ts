export interface User {
  id: string;
  email: string;
}

export type VersionStatus = "processing" | "ready" | "failed";

export interface VersionSummary {
  id: string;
  versionNo: number;
  filename: string;
  status: VersionStatus;
  error: string | null;
  pageCount: number | null;
  warnings: string[];
  createdAt: string;
}

export interface CurrentVersion extends VersionSummary {
  documentType: string | null;
  summary: string | null;
  suggestedQuestions: string[];
  hasEmbeddedInstructions: boolean;
}

export interface DocumentSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  current: CurrentVersion | null;
  versionCount: number;
}

export interface Briefing {
  summary: string;
  document_type: string;
  key_points: string[];
  things_to_check: string[];
  suggested_questions: string[];
  embedded_instructions: string[];
  pages_covered: string;
}

export interface VersionDetail extends VersionSummary {
  sizeBytes: number;
  briefing: Briefing | null;
  isCurrent: boolean;
}

export interface DocumentDetail {
  id: string;
  title: string;
  currentVersionId: string | null;
  createdAt: string;
  versions: VersionDetail[];
}

export interface Citation {
  documentId: string;
  versionId: string;
  documentTitle: string;
  versionNo: number;
  page: number | null;
  citedText: string;
  tableHeader?: string;
  tableCaption?: string;
  superseded?: boolean;
}

export interface Segment {
  text: string;
  citations: Citation[];
}

export type MessageStatus = "answered" | "not_found" | "redacted" | "error";

export interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: MessageStatus;
  createdAt: string;
  segments: Segment[];
}

export interface ChatSummary {
  id: string;
  title: string;
  updatedAt: string;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData)) headers.set("Content-Type", "application/json");
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { ...init, headers, credentials: "same-origin" });
  } catch {
    throw new ApiError("Can't reach the server. Check your connection and try again.", 0);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error ?? `Request failed (${res.status})`, res.status);
  return data as T;
}

export const api = {
  me: () => request<{ user: User }>("/auth/me"),
  signup: (email: string, password: string) =>
    request<{ user: User }>("/auth/signup", { method: "POST", body: JSON.stringify({ email, password }) }),
  login: (email: string, password: string) =>
    request<{ user: User }>("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }),
  logout: () => request<{ ok: true }>("/auth/logout", { method: "POST" }),

  listDocuments: () => request<{ documents: DocumentSummary[] }>("/documents"),
  getDocument: (id: string) => request<{ document: DocumentDetail }>(`/documents/${id}`),
  upload: (file: File, documentId?: string) => {
    const form = new FormData();
    if (documentId) form.append("documentId", documentId);
    form.append("file", file);
    return request<{ documentId: string; versionId: string; versionNo: number }>("/documents", {
      method: "POST",
      body: form,
    });
  },
  deleteDocument: (id: string) => request<{ redactedAnswers: number }>(`/documents/${id}`, { method: "DELETE" }),
  deleteVersion: (id: string, versionId: string) =>
    request<{ redactedAnswers: number }>(`/documents/${id}/versions/${versionId}`, { method: "DELETE" }),
  fileUrl: (documentId: string, versionId: string, page?: number | null) =>
    `/api/documents/${documentId}/versions/${versionId}/file${page ? `#page=${page}` : ""}`,

  listChats: () => request<{ chats: ChatSummary[] }>("/chats"),
  createChat: () => request<{ chat: ChatSummary }>("/chats", { method: "POST" }),
  getChat: (id: string) => request<{ chat: ChatSummary; messages: Message[] }>(`/chats/${id}`),
  deleteChat: (id: string) => request<{ ok: true }>(`/chats/${id}`, { method: "DELETE" }),
};

export type AskEvent =
  | { type: "status"; stage: "searching" | "answering"; sources?: number }
  | { type: "segment"; index: number; text: string }
  | { type: "citation"; index: number; citation: Citation }
  | { type: "done"; message: Message }
  | { type: "error"; error: string };

/** POSTs a question and yields Server-Sent Events as they arrive. */
export async function* ask(
  chatId: string,
  question: string,
  documentIds: string[] | undefined,
  signal: AbortSignal,
): AsyncGenerator<AskEvent> {
  let res: Response;
  try {
    res = await fetch(`/api/chats/${chatId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question, documentIds }),
      credentials: "same-origin",
      signal,
    });
  } catch (err) {
    if (signal.aborted) return;
    throw err;
  }
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    yield { type: "error", error: data.error ?? "Something went wrong. Please try again." };
    return;
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let boundary: number;
    while ((boundary = buffer.indexOf("\n\n")) !== -1) {
      const raw = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const event = raw.match(/^event: (.+)$/m)?.[1];
      const data = raw.match(/^data: (.+)$/m)?.[1];
      if (event && data) yield { type: event, ...JSON.parse(data) } as AskEvent;
    }
  }
}
