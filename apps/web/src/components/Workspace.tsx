"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUp,
  Check,
  ChevronDown,
  FileText,
  Files,
  Loader2,
  LogOut,
  Menu,
  MessageSquare,
  Plus,
  Square,
  Trash2,
  X,
} from "lucide-react";
import {
  api,
  ApiError,
  ask,
  isServerWaking,
  waitForServer,
  type ChatSummary,
  type DocumentDetail,
  type DocumentSummary,
  type Message,
  type Segment,
  type User,
} from "@/lib/api";
import { Logo } from "./Logo";
import { AssistantMessage, UserBubble, type NumberedCitation } from "./MessageView";
import { DocumentPanel, DropZone, LibraryPanel, SourcePanel } from "./Panels";
import { Button, Modal, timeAgo } from "./ui";
import { Notifications, type Toast } from "./Notifications";
import { SidebarResizer } from "./SidebarResizer";

type Panel =
  | { kind: "library" }
  | { kind: "document"; id: string }
  | { kind: "source"; citation: NumberedCitation }
  | null;

interface Live {
  question: string;
  stage: { stage: "searching" | "answering"; sources?: number } | null;
  segments: Segment[];
}

type Confirm =
  | { kind: "deleteDoc"; doc: DocumentDetail }
  | { kind: "deleteVersion"; doc: DocumentDetail; versionId: string; versionNo: number }
  | { kind: "deleteChat"; chat: ChatSummary }
  | null;

function normalizeTitle(name: string) {
  return name.replace(/\.[^.]+$/, "").replace(/[_\-\s]+/g, " ").trim().toLowerCase();
}

/**
 * Leaves the workspace with a full page load rather than a client navigation. Next.js keeps
 * visited pages alive (hidden) to preserve UI state, which would let the next person to sign
 * in on this browser see the previous account's documents and chats. A full load discards it.
 */
function leaveToLogin() {
  window.location.replace("/login");
}

export function Workspace() {
  const [user, setUser] = useState<User | null>(null);
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [docsLoaded, setDocsLoaded] = useState(false);
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [chatId, setChatId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loadingChat, setLoadingChat] = useState(false);
  const [live, setLive] = useState<Live | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [panelRefresh, setPanelRefresh] = useState(0);
  const documentsOpen = panel?.kind === "library" || panel?.kind === "document";
  const [scope, setScope] = useState<string[]>([]);
  const [input, setInput] = useState("");
  const [toasts, setToasts] = useState<Toast[]>([]);
  // Files sent to the server but not yet accepted; shown as placeholder rows in the document list.
  const [pending, setPending] = useState<{ key: string; name: string }[]>([]);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [versionPrompt, setVersionPrompt] = useState<{ file: File; doc: DocumentSummary; rest: File[] } | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [waking, setWaking] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const toast = useCallback((kind: Toast["kind"], title: string, detail?: string) => {
    const id = Date.now() + Math.random();
    // Keep the stack short: at most three toasts at once.
    setToasts((t) => [...t.slice(-2), { id, kind, title, detail }]);
  }, []);
  const dismissToast = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);

  const handleError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) return leaveToLogin();
      toast("error", "Something went wrong", err instanceof Error ? err.message : "Please try again.");
    },
    [toast],
  );

  const loadDocuments = useCallback(async () => {
    try {
      const { documents } = await api.listDocuments();
      setDocuments(documents);
      setDocsLoaded(true);
    } catch (err) {
      handleError(err);
    }
  }, [handleError]);

  const loadChats = useCallback(async () => {
    try {
      setChats((await api.listChats()).chats);
    } catch (err) {
      handleError(err);
    }
  }, [handleError]);

  // Session check and initial load.
  useEffect(() => {
    let cancelled = false;
    const start = async () => {
      try {
        const { user } = await api.me();
        if (cancelled) return;
        setUser(user);
        void loadDocuments();
        void loadChats();
      } catch (err) {
        if (cancelled) return;
        if (!isServerWaking(err)) return leaveToLogin();
        // Free hosting: the API is asleep. Show a waiting screen and try again once it's up.
        setWaking(true);
        try {
          await waitForServer();
        } catch {
          // fall through to one more attempt, which signs out if it still fails
        }
        if (cancelled) return;
        setWaking(false);
        api.me().then(({ user }) => {
          if (cancelled) return;
          setUser(user);
          void loadDocuments();
          void loadChats();
        }, leaveToLogin);
      }
    };
    void start();
    return () => {
      cancelled = true;
    };
  }, [loadDocuments, loadChats]);

  // The document list shows processing status itself; only notify when it isn't on screen.
  const listOpenRef = useRef(false);
  useEffect(() => {
    listOpenRef.current = panel?.kind === "library";
  }, [panel]);

  // Poll while anything is processing; refresh an open document panel when it finishes.
  const processing = documents.some((d) => d.current?.status === "processing");
  const prevProcessing = useRef(new Set<string>());
  useEffect(() => {
    const now = new Set(documents.filter((d) => d.current?.status === "processing").map((d) => d.id));
    const finished = [...prevProcessing.current]
      .filter((id) => !now.has(id))
      .map((id) => documents.find((x) => x.id === id))
      .filter((d): d is DocumentSummary => !!d);
    if (finished.length) setPanelRefresh((n) => n + 1);
    if (finished.length && !listOpenRef.current) {
      const ready = finished.filter((d) => d.current?.status === "ready");
      if (ready.length === 1) toast("success", `“${ready[0]!.title}” is ready`, "Ask a question to get cited answers.");
      if (ready.length > 1) toast("success", `${ready.length} documents are ready`, "Ask a question to get cited answers.");
      for (const d of finished.filter((x) => x.current?.status === "failed"))
        toast("error", `“${d.title}” couldn't be processed`, d.current?.error ?? "Try uploading it again.");
    }
    prevProcessing.current = now;
  }, [documents, toast]);
  useEffect(() => {
    if (!processing) return;
    const t = setInterval(loadDocuments, 2500);
    return () => clearInterval(t);
  }, [processing, loadDocuments]);

  // Load a chat when the user picks one. A counter discards responses that arrive late.
  const openSeq = useRef(0);
  const openChat = useCallback(
    (id: string | null) => {
      const seq = ++openSeq.current;
      setChatId(id);
      setMessages([]);
      if (!id) return;
      setLoadingChat(true);
      api
        .getChat(id)
        .then((r) => seq === openSeq.current && setMessages(r.messages))
        .catch((err) => seq === openSeq.current && handleError(err))
        .finally(() => seq === openSeq.current && setLoadingChat(false));
    },
    [handleError],
  );

  // Keep the newest message in view.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: live ? "auto" : "smooth" });
  }, [messages, live]);

  const readyDocs = useMemo(() => documents.filter((d) => d.current?.status === "ready"), [documents]);
  const scopedDocs = readyDocs.filter((d) => scope.includes(d.id));

  // ------------------------------------------------------------------ uploads

  /** Uploads one file, showing a placeholder row until the server accepts it. Returns null on failure. */
  const startUpload = useCallback(
    async (file: File, documentId?: string) => {
      const key = `${Date.now()}-${Math.random()}`;
      setPending((p) => [...p, { key, name: file.name }]);
      try {
        return await api.upload(file, documentId);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) leaveToLogin();
        else toast("error", `Couldn't upload “${file.name}”`, err instanceof Error ? err.message : "Please try again.");
        return null;
      } finally {
        setPending((p) => p.filter((x) => x.key !== key));
      }
    },
    [toast],
  );

  const uploadFiles = useCallback(
    async (files: File[]) => {
      for (let i = 0; i < files.length; i++) {
        const file = files[i]!;
        const match = documents.find((d) => normalizeTitle(d.title) === normalizeTitle(file.name));
        if (match) {
          // Ask before deciding; the remaining files continue after the user answers.
          setVersionPrompt({ file, doc: match, rest: files.slice(i + 1) });
          return;
        }
        setPanel((p) => p ?? { kind: "library" });
        await startUpload(file);
        await loadDocuments();
      }
    },
    [documents, loadDocuments, startUpload],
  );

  async function resolveVersionPrompt(asNewVersion: boolean | null) {
    const prompt = versionPrompt;
    setVersionPrompt(null);
    if (!prompt) return;
    if (asNewVersion !== null) {
      const res = await startUpload(prompt.file, asNewVersion ? prompt.doc.id : undefined);
      if (res && asNewVersion) setPanel({ kind: "document", id: prompt.doc.id });
    }
    await loadDocuments();
    setPanelRefresh((n) => n + 1);
    if (prompt.rest.length) void uploadFiles(prompt.rest);
  }

  async function uploadNewVersion(file: File, documentId: string) {
    await startUpload(file, documentId);
    await loadDocuments();
    setPanelRefresh((n) => n + 1);
  }

  // ------------------------------------------------------------------ deletes

  async function runConfirm() {
    const c = confirm;
    setConfirm(null);
    if (!c) return;
    try {
      if (c.kind === "deleteDoc") {
        // No notification: the document leaves the list, and affected answers show as removed.
        await api.deleteDocument(c.doc.id);
        setScope((s) => s.filter((id) => id !== c.doc.id));
        setPanel({ kind: "library" });
      } else if (c.kind === "deleteVersion") {
        await api.deleteVersion(c.doc.id, c.versionId);
        setPanelRefresh((n) => n + 1);
      } else {
        await api.deleteChat(c.chat.id);
        if (chatId === c.chat.id) openChat(null);
        await loadChats();
        return;
      }
      await loadDocuments();
      if (chatId) setMessages((await api.getChat(chatId)).messages);
    } catch (err) {
      handleError(err);
    }
  }

  // ------------------------------------------------------------------ asking

  async function send(question: string, documentIds: string[] = scope) {
    const q = question.trim();
    if (!q || live) return;
    setInput("");
    let id = chatId;
    const controller = new AbortController();
    abortRef.current = controller;
    setLive({ question: q, stage: { stage: "searching" }, segments: [] });
    try {
      if (!id) {
        id = (await api.createChat()).chat.id;
        setChatId(id);
      }
      for await (const e of ask(id, q, documentIds.length ? documentIds : undefined, controller.signal)) {
        if (e.type === "status") setLive((l) => l && { ...l, stage: { stage: e.stage, sources: e.sources } });
        else if (e.type === "segment")
          setLive((l) => {
            if (!l) return l;
            const segments = [...l.segments];
            while (segments.length <= e.index) segments.push({ text: "", citations: [] });
            segments[e.index] = { ...segments[e.index]!, text: segments[e.index]!.text + e.text };
            return { ...l, segments };
          });
        else if (e.type === "citation")
          setLive((l) => {
            if (!l) return l;
            const segments = [...l.segments];
            while (segments.length <= e.index) segments.push({ text: "", citations: [] });
            const s = segments[e.index]!;
            segments[e.index] = { ...s, citations: [...s.citations, e.citation] };
            return { ...l, segments };
          });
        else if (e.type === "error") toast("error", "Couldn't finish the answer", e.error);
      }
      // The stored messages are the source of truth (status, final citations).
      setMessages((await api.getChat(id)).messages);
    } catch (err) {
      if (!controller.signal.aborted) handleError(err);
      if (id) setMessages((await api.getChat(id).catch(() => ({ messages }))).messages);
    } finally {
      setLive(null);
      abortRef.current = null;
      void loadChats();
      inputRef.current?.focus();
    }
  }

  function stop() {
    abortRef.current?.abort();
  }

  function newChat() {
    if (live) return;
    openChat(null);
    setSidebarOpen(false);
    inputRef.current?.focus();
  }

  async function logout() {
    await api.logout().catch(() => {});
    leaveToLogin();
  }

  if (!user) {
    return (
      <div className="grid h-full place-items-center px-6">
        <div className="flex flex-col items-center text-center" role="status">
          <Loader2 className="size-6 animate-spin text-muted" />
          {waking && (
            <>
              <p className="mt-4 font-medium">Starting the server…</p>
              <p className="mt-1 max-w-xs text-sm text-muted">
                It sleeps when nobody is using it and takes up to a minute to wake. This page will open by itself.
              </p>
            </>
          )}
        </div>
      </div>
    );
  }

  const suggestions = readyDocs
    .flatMap((d) => d.current?.suggestedQuestions.slice(0, 2).map((q) => ({ q, doc: d })) ?? [])
    .slice(0, 4);

  // ------------------------------------------------------------------ layout

  return (
    <div className="flex h-full overflow-hidden">
      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-64 shrink-0 flex-col border-r border-line bg-sidebar transition-transform md:relative md:w-[var(--sidebar-w)] md:translate-x-0 ${
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="flex h-14 items-center justify-between px-4">
          <Logo />
          <button className="md:hidden" onClick={() => setSidebarOpen(false)} aria-label="Close menu">
            <X className="size-4" />
          </button>
        </div>
        <div className="space-y-1 px-3">
          <button
            onClick={newChat}
            className="flex w-full items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-sm font-medium shadow-sm hover:bg-stone-50"
          >
            <Plus className="size-4" /> New chat
          </button>
          <button
            onClick={() => {
              // Toggle: closes the documents panel (list or a document) if it's open.
              setPanel(documentsOpen ? null : { kind: "library" });
              setSidebarOpen(false);
            }}
            aria-pressed={documentsOpen}
            className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm transition ${
              documentsOpen ? "bg-stone-200/80 font-medium text-ink" : "text-stone-700 hover:bg-stone-200/60"
            }`}
          >
            <Files className="size-4" /> Documents
            <span className="ml-auto text-xs text-muted">{documents.length}</span>
          </button>
        </div>
        <div className="mt-4 px-5 text-[11px] font-medium uppercase tracking-wide text-muted">Chats</div>
        <nav className="thin-scroll mt-1 flex-1 overflow-y-auto px-3 pb-3">
          {chats.length === 0 && <p className="px-2 py-2 text-xs text-muted">Your conversations will appear here.</p>}
          {chats.map((c) => (
            <div
              key={c.id}
              className={`group flex items-center rounded-lg ${c.id === chatId ? "bg-stone-200/80" : "hover:bg-stone-200/50"}`}
            >
              <button
                onClick={() => {
                  if (live) return;
                  openChat(c.id);
                  setSidebarOpen(false);
                }}
                className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left text-sm"
              >
                <MessageSquare className="size-3.5 shrink-0 text-muted" />
                <span className="truncate">{c.title}</span>
              </button>
              <button
                onClick={() => setConfirm({ kind: "deleteChat", chat: c })}
                className="mr-1 rounded p-1 text-muted opacity-0 hover:text-red-600 group-hover:opacity-100"
                aria-label={`Delete chat ${c.title}`}
              >
                <Trash2 className="size-3.5" />
              </button>
            </div>
          ))}
        </nav>
        <div className="flex items-center gap-2 border-t border-line px-4 py-3 text-sm">
          <div className="grid size-7 shrink-0 place-items-center rounded-full bg-stone-300 text-xs font-semibold uppercase">
            {user.email[0]}
          </div>
          <span className="min-w-0 flex-1 truncate text-stone-700">{user.email}</span>
          <button onClick={logout} className="rounded p-1 text-muted hover:text-ink" aria-label="Sign out" title="Sign out">
            <LogOut className="size-4" />
          </button>
        </div>
        <SidebarResizer />
      </aside>
      {sidebarOpen && <div className="fixed inset-0 z-30 bg-black/20 md:hidden" onClick={() => setSidebarOpen(false)} />}

      {/* Chat */}
      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-4">
          <button className="md:hidden" onClick={() => setSidebarOpen(true)} aria-label="Open menu">
            <Menu className="size-5" />
          </button>
          <h1 className="min-w-0 flex-1 truncate text-sm font-medium">
            {chatId ? chats.find((c) => c.id === chatId)?.title ?? "Chat" : "New chat"}
          </h1>
          {!panel && (
            <Button variant="ghost" onClick={() => setPanel({ kind: "library" })}>
              <Files className="size-4" /> Documents
            </Button>
          )}
        </header>

        <div ref={scrollRef} className="thin-scroll flex-1 overflow-y-auto">
          <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
            {loadingChat ? (
              <div className="grid place-items-center py-20">
                <Loader2 className="size-5 animate-spin text-muted" />
              </div>
            ) : messages.length === 0 && !live ? (
              <EmptyState
                docsLoaded={docsLoaded}
                documents={documents}
                readyCount={readyDocs.length}
                suggestions={suggestions}
                onFiles={uploadFiles}
                onAsk={(q, docId) => send(q, [docId])}
              />
            ) : (
              <div className="space-y-7">
                {messages.map((m, i) =>
                  m.role === "user" ? (
                    <div key={m.id} className="animate-fade-in">
                      <UserBubble text={m.content} />
                    </div>
                  ) : (
                    <div key={m.id} className="animate-fade-in">
                      <AssistantMessage
                        message={m}
                        onCite={(c) => setPanel({ kind: "source", citation: c })}
                        onAskAgain={() => {
                          const q = messages[i - 1];
                          if (q?.role === "user") void send(q.content, []);
                        }}
                      />
                    </div>
                  ),
                )}
                {live && (
                  <>
                    <UserBubble text={live.question} />
                    <AssistantMessage
                      message={{ status: "answered", segments: live.segments, content: "" }}
                      streaming
                      stage={live.stage}
                      onCite={(c) => setPanel({ kind: "source", citation: c })}
                    />
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Composer */}
        <div className="shrink-0 px-4 pb-4 sm:px-6">
          <div className="mx-auto max-w-3xl">
            <div className="rounded-2xl border border-line bg-surface shadow-sm transition focus-within:border-stone-300 focus-within:shadow-md">
              <textarea
                ref={inputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void send(input);
                  }
                }}
                rows={1}
                placeholder={
                  readyDocs.length
                    ? scopedDocs.length === 1
                      ? `Ask about “${scopedDocs[0]!.title}”…`
                      : "Ask a question about your documents…"
                    : "Upload a document to start asking questions"
                }
                disabled={readyDocs.length === 0 && !live}
                className="field-sizing-content max-h-48 min-h-[52px] w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-[15px] outline-none placeholder:text-stone-400 disabled:cursor-not-allowed"
              />
              <div className="flex items-center gap-2 px-2.5 pb-2.5">
                <ScopePicker docs={readyDocs} scope={scope} setScope={setScope} />
                <div className="flex-1" />
                {live ? (
                  <button
                    onClick={stop}
                    className="grid size-8 place-items-center rounded-lg bg-ink text-on-ink hover:bg-ink-hover"
                    aria-label="Stop"
                  >
                    <Square className="size-3 fill-current" />
                  </button>
                ) : (
                  <button
                    onClick={() => send(input)}
                    disabled={!input.trim() || readyDocs.length === 0}
                    className="grid size-8 place-items-center rounded-lg bg-accent text-white transition hover:bg-accent-hover disabled:bg-stone-200 disabled:text-stone-400"
                    aria-label="Send"
                  >
                    <ArrowUp className="size-4" />
                  </button>
                )}
              </div>
            </div>
            <p className="mt-2 text-center text-[11px] text-muted">
              Answers come only from your documents and cite their sources. Check the source before acting on an answer.
            </p>
          </div>
        </div>
      </main>

      {/* Right panel */}
      {panel && (
        <>
          <div className="fixed inset-0 z-30 bg-black/20 lg:hidden" onClick={() => setPanel(null)} />
          <aside
            key={panel.kind === "source" ? `s${panel.citation.n}${panel.citation.versionId}` : panel.kind}
            className="fixed inset-y-0 right-0 z-40 flex w-full max-w-[400px] animate-slide-in flex-col border-l border-line bg-surface lg:static lg:z-auto"
          >
            {panel.kind === "library" && (
              <LibraryPanel
                documents={documents}
                pending={pending}
                onFiles={uploadFiles}
                onOpen={(id) => setPanel({ kind: "document", id })}
                onClose={() => setPanel(null)}
              />
            )}
            {panel.kind === "document" && (
              <DocumentPanel
                documentId={panel.id}
                refreshKey={panelRefresh}
                onBack={() => setPanel({ kind: "library" })}
                onClose={() => setPanel(null)}
                onAsk={(q, docId) => {
                  if (window.innerWidth < 1024) setPanel(null);
                  void send(q, [docId]);
                }}
                onScope={(docId) => {
                  setScope([docId]);
                  if (window.innerWidth < 1024) setPanel(null);
                  inputRef.current?.focus();
                }}
                onNewVersion={uploadNewVersion}
                onDelete={(doc) => setConfirm({ kind: "deleteDoc", doc })}
                onDeleteVersion={(doc, versionId, versionNo) => setConfirm({ kind: "deleteVersion", doc, versionId, versionNo })}
              />
            )}
            {panel.kind === "source" && (
              <SourcePanel
                citation={panel.citation}
                onClose={() => setPanel(null)}
                onOpenDocument={(id) => setPanel({ kind: "document", id })}
              />
            )}
          </aside>
        </>
      )}

      {/* Dialogs */}
      <Modal
        open={!!versionPrompt}
        onClose={() => resolveVersionPrompt(null)}
        title="Is this a new version?"
        footer={
          <>
            <Button onClick={() => resolveVersionPrompt(false)}>Keep both</Button>
            <Button variant="primary" data-autofocus onClick={() => resolveVersionPrompt(true)}>
              Replace with new version
            </Button>
          </>
        }
      >
        You already have <strong className="text-ink">“{versionPrompt?.doc.title}”</strong>. If you upload{" "}
        <strong className="text-ink">{versionPrompt?.file.name}</strong> as a new version, answers will only come from the new
        one, starting now. The old version stays in its history until you delete it.
      </Modal>

      <Modal
        open={!!confirm}
        onClose={() => setConfirm(null)}
        title={
          confirm?.kind === "deleteDoc"
            ? `Delete “${confirm.doc.title}”?`
            : confirm?.kind === "deleteVersion"
              ? `Delete version ${confirm.versionNo}?`
              : "Delete this chat?"
        }
        footer={
          <>
            <Button data-autofocus onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={runConfirm}>
              Delete permanently
            </Button>
          </>
        }
      >
        {confirm?.kind === "deleteDoc" &&
          `This permanently deletes the file, all ${confirm.doc.versions.length} version${confirm.doc.versions.length > 1 ? "s" : ""}, every passage taken from it, and every chat answer that used it. This can't be undone.`}
        {confirm?.kind === "deleteVersion" &&
          "This permanently deletes this version's file and passages, and every chat answer that used it. This can't be undone."}
        {confirm?.kind === "deleteChat" && "This permanently deletes the conversation. Your documents aren't affected."}
      </Modal>

      <Notifications toasts={toasts} dismissToast={dismissToast} />
    </div>
  );
}

function EmptyState({
  docsLoaded,
  documents,
  readyCount,
  suggestions,
  onFiles,
  onAsk,
}: {
  docsLoaded: boolean;
  documents: DocumentSummary[];
  readyCount: number;
  suggestions: { q: string; doc: DocumentSummary }[];
  onFiles: (files: File[]) => void;
  onAsk: (q: string, docId: string) => void;
}) {
  if (!docsLoaded) return null;
  if (documents.length === 0) {
    return (
      <div className="mx-auto max-w-lg animate-fade-in pt-10 text-center">
        <h2 className="text-2xl font-semibold tracking-tight">Start with a document</h2>
        <p className="mt-2 text-muted">
          Upload a contract, policy, manual or report. You&apos;ll get a short briefing on what&apos;s inside, then you can ask
          it anything.
        </p>
        <div className="mt-8">
          <DropZone onFiles={onFiles} />
        </div>
      </div>
    );
  }
  if (readyCount === 0) {
    return (
      <div className="mx-auto max-w-md animate-fade-in pt-16 text-center">
        <Loader2 className="mx-auto size-6 animate-spin text-accent" />
        <h2 className="mt-4 text-lg font-semibold">Reading your documents…</h2>
        <p className="mt-1 text-sm text-muted">
          Extracting text and tables page by page and writing a briefing. You can ask questions as soon as one is ready.
        </p>
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-xl animate-fade-in pt-10 text-center">
      <h2 className="text-2xl font-semibold tracking-tight">What do you want to know?</h2>
      <p className="mt-2 text-muted">
        Ask about your {readyCount} document{readyCount > 1 ? "s" : ""}. Every answer cites the exact passage it came from.
      </p>
      {suggestions.length > 0 && (
        <div className="mt-8 grid gap-2 text-left sm:grid-cols-2">
          {suggestions.map(({ q, doc }) => (
            <button
              key={q}
              onClick={() => onAsk(q, doc.id)}
              className="rounded-xl border border-line bg-surface p-3.5 text-sm transition hover:border-accent/40 hover:bg-accent-soft"
            >
              <span className="line-clamp-2">{q}</span>
              <span className="mt-1.5 flex items-center gap-1 text-xs text-muted">
                <FileText className="size-3" />
                <span className="truncate">{doc.title}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ScopePicker({
  docs,
  scope,
  setScope,
}: {
  docs: DocumentSummary[];
  scope: string[];
  setScope: (s: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);
  const active = docs.filter((d) => scope.includes(d.id));
  const label =
    active.length === 0 ? "All documents" : active.length === 1 ? active[0]!.title : `${active.length} documents`;
  if (docs.length === 0) return null;
  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        className={`inline-flex max-w-[240px] items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
          active.length ? "bg-accent-soft text-accent" : "text-muted hover:bg-stone-100"
        }`}
      >
        <Files className="size-3.5 shrink-0" />
        <span className="truncate">{label}</span>
        <ChevronDown className="size-3 shrink-0" />
      </button>
      {open && (
        <div className="absolute bottom-full left-0 z-20 mb-2 w-72 animate-fade-in rounded-xl border border-line bg-surface p-1.5 shadow-xl">
          <div className="px-2.5 pb-1.5 pt-1 text-[11px] font-medium uppercase tracking-wide text-muted">Search in</div>
          <button
            onClick={() => setScope([])}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-stone-100"
          >
            <span className="flex-1">All documents</span>
            {active.length === 0 && <Check className="size-4 text-accent" />}
          </button>
          <div className="thin-scroll max-h-60 overflow-y-auto">
            {docs.map((d) => {
              const on = scope.includes(d.id);
              return (
                <button
                  key={d.id}
                  onClick={() => setScope(on ? scope.filter((id) => id !== d.id) : [...scope, d.id])}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-stone-100"
                >
                  <FileText className="size-3.5 shrink-0 text-muted" />
                  <span className="min-w-0 flex-1 truncate">{d.title}</span>
                  <span className="shrink-0 text-[11px] text-muted">{timeAgo(d.updatedAt)}</span>
                  {on && <Check className="size-4 shrink-0 text-accent" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
