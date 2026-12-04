import * as pdfjsLib from "./assets/pdfjs/pdf.min.mjs";

// Resolve against this module, not the document: PDF.js resolves a relative
// workerSrc against pdf.min.mjs and would look for assets/pdfjs/assets/...
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL("./assets/pdfjs/pdf.worker.min.mjs", import.meta.url).href;

const KIND = {
  motivation: { en: "MOTIVATION", cn: "动机" },
  method: { en: "METHOD", cn: "方法" },
  finding: { en: "FINDING", cn: "发现" },
  key: { en: "KEY POINT", cn: "重点" },
};

const stage = document.querySelector("#pdf-stage");
const notesList = document.querySelector("#notes-list");
const notesCount = document.querySelector("#notes-count");
const topTitle = document.querySelector("#top-title");
const downloadLink = document.querySelector("#download-pdf");
const downloadLabel = document.querySelector("#download-label");
const sourceLink = document.querySelector("#source-link");
const notesPanel = document.querySelector("#notes-panel");
const notesToggle = document.querySelector("#notes-toggle");
const notesFabCount = document.querySelector("#notes-fab-count");
const notesBackdrop = document.querySelector("#notes-backdrop");
const notesClose = document.querySelector("#notes-close");
const progress = document.querySelector("#progress");
const pop = document.querySelector("#note-pop");
const popKind = document.querySelector("#note-pop-kind");
const popPage = document.querySelector("#note-pop-page");
const popCn = document.querySelector("#note-pop-cn");
const popClose = document.querySelector("#note-pop-close");
const userNotesBox = document.querySelector("#user-notes");
const userNotesList = document.querySelector("#user-notes-list");
const userCount = document.querySelector("#user-count");
const syncState = document.querySelector("#sync-state");
const exportNotes = document.querySelector("#export-notes");
const importNotes = document.querySelector("#import-notes");
const importNotesFile = document.querySelector("#import-notes-file");

let notes = [];
let currentPaper = null;
let notesByPage = new Map();
let userNotes = [];
let userNotesByPage = new Map();
let pdf = null;
let pendingJump = null;
let pendingUserJump = null;
let selectionData = null;
let annotationMenu = null;
let annotationEditor = null;
let pdfSourceUsed = null;
const annotationStoragePrefix = "paper-shelf:annotations:v1:";
const MAX_NOTE_LENGTH = 2000;
const MAX_HIGHLIGHT_RECTS = 40;
const MAX_QUOTE_LENGTH = 1200;
const MOBILE_QUERY = "(max-width: 900px), (max-height: 500px) and (pointer: coarse), (pointer: coarse) and (orientation: landscape)";
const API_BASE = "https://paper-shelf-api.hudsonhuang.workers.dev";
const isMobileLayout = () => window.matchMedia(MOBILE_QUERY).matches;
const views = [];

function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  try {
    const scope = new URL("sw.js", location.href).href;
    navigator.serviceWorker.register(scope, { scope: "./", updateViaCache: "none" }).catch((err) => {
      console.warn("service worker registration failed", err);
    });
  } catch (err) {
    console.warn("service worker unavailable", err);
  }
}

// Pull the whole PDF once the first page is on screen, so the next visit (and
// the next paper section) comes from the service-worker cache.
let pdfWarmTimer = null;
function warmPdfCache() {
  if (!("serviceWorker" in navigator) || !pdfSourceUsed) return;
  if (/^https?:\/\//.test(pdfSourceUsed)) return;
  const conn = navigator.connection;
  const meter = conn && (conn.saveData || /(^|-)2g$/.test(conn.effectiveType || ""));
  // On a slow link only cache papers small enough to be worth the background read.
  const tooBig = conn && /(^|-)3g$/.test(conn.effectiveType || "") && Number(currentPaper?.local_pdf_bytes || 0) > 8 * 1024 * 1024;
  if (meter || tooBig) return;
  clearTimeout(pdfWarmTimer);
  // Wait until the reader has settled: warming while the first pages are still
  // loading would steal bandwidth from the range requests that matter.
  pdfWarmTimer = setTimeout(() => {
    const run = () => fetch(pdfSourceUsed, { cache: "force-cache", priority: "low" }).catch(() => {});
    if ("requestIdleCallback" in window) requestIdleCallback(run, { timeout: 5000 });
    else run();
  }, 20000);
}

function esc(s = "") {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function pad(n) {
  return String(n).padStart(2, "0");
}

function kindOf(note) {
  return KIND[note.kind] || KIND.key;
}

function loadUserNotes(slug) {
  try {
    const data = JSON.parse(localStorage.getItem(annotationStoragePrefix + slug) || "[]");
    if (!Array.isArray(data)) return [];
    return data.filter((n) => n && typeof n === "object" && n.id && n.page && Array.isArray(n.rects)).map((n) => ({
      ...n,
      quote: typeof n.quote === "string" ? n.quote : "",
      note: typeof n.note === "string" ? n.note : "",
    }));
  } catch (_) {
    return [];
  }
}

function persistUserNotes() {
  if (!currentPaper) return;
  try {
    localStorage.setItem(annotationStoragePrefix + currentPaper.slug, JSON.stringify(userNotes));
  } catch (err) {
    console.warn("annotation save failed", err);
    alert("标注保存失败：浏览器本地存储空间不足或被禁用。");
  }
}

function setSync(state, text) {
  if (!syncState) return;
  syncState.dataset.state = state;
  syncState.textContent = text;
}

async function apiRequest(path, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeout || 8000);
  try {
    const headers = {};
    if (options.body) headers["Content-Type"] = "application/json";
    if (options.token) headers["X-Edit-Token"] = options.token;
    const res = await fetch(API_BASE + path, {
      method: options.method,
      body: options.body,
      headers,
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

// 4xx means the request itself is wrong (too long, not ours): retrying cannot
// help, and it must not be reported as "server offline".
const isClientError = (err) => Number.isInteger(err?.status) && err.status >= 400 && err.status < 500;
// A note can be edited only by the browser that created it: the edit token is
// returned once by POST and never exposed by GET.
const noteIsOwned = (note) => Boolean(note?.token) || String(note?.id || "").startsWith("u-");

async function hydrateSharedAnnotations() {
  if (!currentPaper) return;
  try {
    const data = await apiRequest(`/api/annotations?paper=${encodeURIComponent(currentPaper.slug)}`);
    if (!Array.isArray(data.annotations)) return;
    const localById = new Map(userNotes.map((n) => [n.id, n]));
    const merged = new Map();
    for (const remote of data.annotations) {
      const local = localById.get(remote.id);
      const note = {
        ...remote,
        quote: typeof remote.quote === "string" ? remote.quote : "",
        note: typeof remote.note === "string" ? remote.note : "",
        token: local?.token,
      };
      // An unsynced local edit wins over the server copy.
      if (local?.dirty) {
        note.note = local.note;
        note.dirty = true;
        note.updatedAt = local.updatedAt;
      }
      merged.set(note.id, note);
    }
    // Notes created while the server was unreachable stay in the list and are
    // retried below instead of being dropped on reload.
    for (const note of userNotes) if (!merged.has(note.id)) merged.set(note.id, note);
    userNotes = [...merged.values()];
    indexUserNotes();
    renderUserNotes();
    persistUserNotes();
    refreshUserHighlights();
    await flushLocalNotes();
  } catch (err) {
    console.warn("shared annotations unavailable", err);
    setSync("offline", "离线");
  }
}

async function flushLocalNotes() {
  const pending = userNotes.filter((n) => n.pending || n.dirty);
  if (!pending.length) {
    setSync("online", "已同步");
    return;
  }
  setSync("pending", `${pending.length} 条待同步`);
  for (const note of pending) {
    try {
      if (note.pending && String(note.id).startsWith("u-")) {
        const data = await apiRequest("/api/annotations", {
          method: "POST",
          body: JSON.stringify({
            paper: currentPaper.slug,
            page: note.page,
            rects: note.rects,
            quote: note.quote,
            note: note.note,
          }),
        });
        const created = data.annotation;
        note.id = created.id;
        note.created_at = created.created_at;
        note.token = created.token;
        delete note.pending;
      } else if (note.dirty) {
        await apiRequest(`/api/annotations/${encodeURIComponent(note.id)}`, {
          method: "PATCH",
          body: JSON.stringify({ note: note.note }),
          token: note.token,
        });
        delete note.dirty;
      }
    } catch (err) {
      if (isClientError(err)) {
        // The server refused this note for good; keep it on the device.
        delete note.pending;
        delete note.dirty;
        note.localOnly = true;
        console.warn("note cannot be synced", err);
        continue;
      }
      break; // still offline: leave the rest queued for the next visit
    }
  }
  persistUserNotes();
  indexUserNotes();
  renderUserNotes();
  refreshUserHighlights();
  const left = userNotes.filter((n) => n.pending || n.dirty);
  if (left.length) setSync("pending", `${left.length} 条待同步`);
  else setSync("online", "已同步");
}


function indexUserNotes() {
  userNotes.sort((a, b) => a.page - b.page || (a.rects?.[0]?.[1] || 0) - (b.rects?.[0]?.[1] || 0));
  userNotesByPage = new Map();
  for (const note of userNotes) {
    if (!userNotesByPage.has(note.page)) userNotesByPage.set(note.page, []);
    userNotesByPage.get(note.page).push(note);
  }
}

function userNoteStatus(note) {
  if (note.pending) return `<span class="user-note-flag" data-flag="pending">待上传</span>`;
  if (note.dirty) return `<span class="user-note-flag" data-flag="pending">待更新</span>`;
  if (note.localOnly) return `<span class="user-note-flag" data-flag="local">仅本机</span>`;
  return "";
}

function renderUserNotes() {
  userCount.textContent = pad(userNotes.length);
  userNotesBox.hidden = false;
  if (!userNotes.length) {
    userNotesList.innerHTML = `<p class="user-note-empty">还没有批注。选中正文，右键或点浮动按钮即可高亮；保存后所有访问者都能看到。</p>`;
    return;
  }
  userNotesList.innerHTML = userNotes
    .map((n, i) => {
      const quote = n.quote || "";
      const q = quote.length > 120 ? `${quote.slice(0, 119)}…` : quote;
      const body = n.note ? esc(n.note) : `<span class="user-note-empty">（无文字批注）</span>`;
      return `
        <button class="user-note-item" type="button" data-user-note="${i}">
          <span class="user-note-quote">${esc(q)}${userNoteStatus(n)}</span>
          <span class="user-note-body">${body}</span>
        </button>`;
    })
    .join("");
  userNotesList.querySelectorAll(".user-note-item").forEach((el) => {
    el.addEventListener("click", () => jumpToUserNote(Number(el.dataset.userNote)));
  });
}

function drawUserHighlights(sheet) {
  const layer = sheet?.querySelector(".user-hl-layer");
  if (!layer) return;
  layer.innerHTML = "";
  const page = Number(sheet.dataset.page);
  for (const note of userNotesByPage.get(page) || []) {
    for (const r of note.rects || []) {
      const el = document.createElement("button");
      el.type = "button";
      el.className = "user-hl";
      el.dataset.userId = note.id;
      el.title = note.note || (noteIsOwned(note) ? "我的批注" : "共享批注");
      el.style.left = `${r[0] * 100}%`;
      el.style.top = `${r[1] * 100}%`;
      el.style.width = `${r[2] * 100}%`;
      el.style.height = `${r[3] * 100}%`;
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        openAnnotationEditor(note);
      });
      layer.append(el);
    }
  }
}

function refreshUserHighlights() {
  document.querySelectorAll(".page-sheet").forEach(drawUserHighlights);
}

function jumpToUserNote(index) {
  const note = userNotes[index];
  if (!note) return;
  const sheet = stage.querySelector(`.page-sheet[data-page="${note.page}"]`);
  if (!sheet) return;
  if (isMobileLayout() && window.__closeMobileNotes) {
    window.__closeMobileNotes();
  }
  sheet.scrollIntoView({ behavior: "smooth", block: "center" });
  setTimeout(() => sheet.querySelector(".user-hl, .hl")?.focus({ preventScroll: true }), 450);
  const flash = () => {
    const els = [...sheet.querySelectorAll(`.user-hl[data-user-id="${note.id}"]`)];
    if (!els.length) return false;
    els.forEach((el) => {
      el.classList.add("flash");
      setTimeout(() => el.classList.remove("flash"), 1100);
    });
    return true;
  };
  if (!flash()) setTimeout(flash, 500);
}

function mergeLineRects(rects) {
  // A PDF line is made of many text spans, so getClientRects() returns one
  // fragment per span. Merge fragments that sit on the same visual line and
  // are horizontally adjacent; otherwise a five-line quote produces dozens of
  // rects and the shared API rejects it.
  const sorted = [...rects].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  const out = [];
  for (const r of sorted) {
    const prev = out[out.length - 1];
    if (prev) {
      const lineTol = Math.max(prev[3], r[3]) * 0.6;
      const prevMid = prev[1] + prev[3] / 2;
      const mid = r[1] + r[3] / 2;
      const gap = r[0] - (prev[0] + prev[2]);
      if (Math.abs(mid - prevMid) <= lineTol && gap <= lineTol) {
        const right = Math.max(prev[0] + prev[2], r[0] + r[2]);
        const top = Math.min(prev[1], r[1]);
        const bottom = Math.max(prev[1] + prev[3], r[1] + r[3]);
        prev[0] = Math.min(prev[0], r[0]);
        prev[1] = top;
        prev[2] = right - prev[0];
        prev[3] = bottom - top;
        continue;
      }
    }
    out.push([...r]);
  }
  return out;
}

function getSelectionData() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  const start = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer;
  const sheet = start?.closest?.(".page-sheet");
  if (!sheet) return null;
  const pageRect = sheet.getBoundingClientRect();
  if (!pageRect.width || !pageRect.height) return null;
  const rects = [];
  for (const r of range.getClientRects()) {
    if (r.width < 1 || r.height < 1) continue;
    const left = Math.max(r.left, pageRect.left);
    const top = Math.max(r.top, pageRect.top);
    const right = Math.min(r.right, pageRect.right);
    const bottom = Math.min(r.bottom, pageRect.bottom);
    if (right <= left || bottom <= top) continue;
    rects.push([
      (left - pageRect.left) / pageRect.width,
      (top - pageRect.top) / pageRect.height,
      (right - left) / pageRect.width,
      (bottom - top) / pageRect.height,
    ]);
  }
  if (!rects.length) return null;
  const quote = sel.toString().replace(/\s+/g, " ").trim();
  if (!quote) return null;
  return { page: Number(sheet.dataset.page), rects: mergeLineRects(rects), quote };
}

function hideSelectionMenu() {
  if (annotationMenu) annotationMenu.hidden = true;
}

function showSelectionMenu(x, y) {
  if (!annotationMenu || !selectionData) return;
  annotationMenu.hidden = false;
  const r = annotationMenu.getBoundingClientRect();
  let left = x - r.width / 2;
  left = Math.max(10, Math.min(left, window.innerWidth - r.width - 10));
  let top = y - r.height - 56;
  if (top < 64) top = y + 52;
  annotationMenu.style.left = `${left}px`;
  annotationMenu.style.top = `${top}px`;
}

function setupAnnotationUI() {
  annotationMenu = document.createElement("div");
  annotationMenu.className = "selection-menu";
  annotationMenu.hidden = true;
  annotationMenu.innerHTML = `<button type="button">高亮并批注</button>`;
  document.body.append(annotationMenu);
  annotationMenu.addEventListener("pointerdown", (e) => e.preventDefault());
  annotationMenu.addEventListener("mousedown", (e) => e.preventDefault());
  annotationMenu.querySelector("button").addEventListener("click", () => {
    const data = selectionData;
    hideSelectionMenu();
    if (!data) return;
    if (data.rects.length > MAX_HIGHLIGHT_RECTS) {
      alert(`这次选了 ${data.rects.length} 行，太长了。请分几次标注，每次不超过 ${MAX_HIGHLIGHT_RECTS} 行。`);
      return;
    }
    if (data.quote.length > MAX_QUOTE_LENGTH) {
      alert(`选中的原文有 ${data.quote.length} 个字，超过 ${MAX_QUOTE_LENGTH} 字上限，请缩短选区。`);
      return;
    }
    openAnnotationEditor(null, data);
  });

  annotationEditor = document.createElement("dialog");
  annotationEditor.className = "annotation-editor";
  annotationEditor.innerHTML = `
    <p class="eyebrow">ANNOTATION</p>
    <h3 class="annotation-title">我的批注</h3>
    <blockquote class="annotation-quote"></blockquote>
    <p class="annotation-readonly" hidden>这条批注由别人写下，只能读。</p>
    <label for="annotation-note">批注（可选）</label>
    <textarea id="annotation-note" maxlength="2000" placeholder="写下你的想法…"></textarea>
    <p class="annotation-count" aria-live="polite"></p>
    <div class="annotation-actions">
      <button class="danger" type="button" data-action="delete" hidden>删除</button>
      <span class="spacer"></span>
      <button type="button" data-action="cancel">取消</button>
      <button class="primary" type="button" data-action="save">保存</button>
    </div>`;
  document.body.append(annotationEditor);

  let editing = null;
  let draft = null;

  const close = () => {
    if (annotationEditor.open) annotationEditor.close();
    editing = null;
    draft = null;
  };

  const updateCount = () => {
    const ta = annotationEditor.querySelector("#annotation-note");
    const count = annotationEditor.querySelector(".annotation-count");
    const left = MAX_NOTE_LENGTH - ta.value.length;
    count.textContent = left < 200 ? `还能写 ${left} 字` : "";
    count.dataset.low = left <= 0 ? "1" : "";
  };

  const open = (note, data) => {
    editing = note;
    draft = data;
    const owned = !note || noteIsOwned(note);
    annotationEditor.querySelector(".annotation-title").textContent = owned ? "我的批注" : "共享批注";
    annotationEditor.querySelector(".annotation-readonly").hidden = owned;
    annotationEditor.querySelector(".annotation-quote").textContent = note ? note.quote : data.quote;
    const ta = annotationEditor.querySelector("#annotation-note");
    ta.value = note?.note || "";
    ta.readOnly = !owned;
    updateCount();
    const del = annotationEditor.querySelector('[data-action="delete"]');
    del.hidden = !note || !owned;
    annotationEditor.querySelector('[data-action="save"]').hidden = !owned;
    if (!annotationEditor.open) annotationEditor.showModal();
    setTimeout(() => ta.focus(), 50);
  };

  annotationEditor.querySelector("#annotation-note").addEventListener("input", updateCount);

  annotationEditor.addEventListener("click", async (e) => {
    const action = e.target.closest("[data-action]")?.dataset.action;
    if (action === "cancel") close();
    if (action === "save") {
      const saveBtn = annotationEditor.querySelector('[data-action="save"]');
      if (saveBtn.disabled) return;
      const noteText = annotationEditor.querySelector("#annotation-note").value.trim();
      if (noteText.length > MAX_NOTE_LENGTH) {
        alert(`批注最多 ${MAX_NOTE_LENGTH} 字，请删掉 ${noteText.length - MAX_NOTE_LENGTH} 字再保存。`);
        return;
      }
      saveBtn.disabled = true;
      let keepOpen = false;
      try {
        if (editing) {
          editing.note = noteText;
          editing.updatedAt = new Date().toISOString();
          if (!String(editing.id).startsWith("u-")) {
            try {
              await apiRequest(`/api/annotations/${encodeURIComponent(editing.id)}`, {
                method: "PATCH",
                body: JSON.stringify({ note: noteText }),
                token: editing.token,
              });
              delete editing.dirty;
              delete editing.localOnly;
            } catch (err) {
              console.warn("shared update failed", err);
              if (isClientError(err)) {
                // Not our note (403), already gone (404), or invalid input.
                editing.localOnly = true;
                delete editing.dirty;
                alert(`这次修改没有同步到服务器：${err.message}。改动只保留在本机。`);
              } else {
                editing.dirty = true;
                alert("共享服务器暂时不可用，修改已保留在本机，下次打开会自动重试。");
              }
            }
          }
        } else if (draft) {
          const localNote = {
            id: `u-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            page: draft.page,
            rects: draft.rects,
            quote: draft.quote,
            note: noteText,
            created_at: new Date().toISOString(),
            pending: true,
          };
          try {
            const data = await apiRequest("/api/annotations", {
              method: "POST",
              body: JSON.stringify({
                paper: currentPaper.slug,
                page: draft.page,
                rects: draft.rects,
                quote: draft.quote,
                note: noteText,
              }),
            });
            userNotes.push(data.annotation);
          } catch (err) {
            console.warn("shared save failed", err);
            if (isClientError(err)) {
              // Rejecting is final: do not pretend this note exists locally.
              alert(`这条标注没有保存：${err.message}。请缩短选区或稍后再试。`);
              keepOpen = true;
            } else {
              userNotes.push(localNote);
              alert("共享服务器暂时不可用，标注已暂存在本机，下次打开这篇论文会自动重试上传。");
            }
          }
        }
      } finally {
        saveBtn.disabled = false;
      }
      if (keepOpen) return;
      persistUserNotes();
      indexUserNotes();
      renderUserNotes();
      refreshUserHighlights();
      const unsynced = userNotes.filter((n) => n.pending || n.dirty).length;
      setSync(unsynced ? "pending" : "online", unsynced ? `${unsynced} 条待同步` : "已同步");
      close();
      window.getSelection()?.removeAllRanges();
    }
    if (action === "delete" && editing) {
      const target = editing;
      if (!noteIsOwned(target)) return;
      if (!confirm("删除这条批注？所有打开这篇论文的人都会看不到它。")) return;
      if (!String(target.id).startsWith("u-")) {
        try {
          await apiRequest(`/api/annotations/${encodeURIComponent(target.id)}`, {
            method: "DELETE",
            token: target.token,
          });
        } catch (err) {
          console.warn("shared delete failed", err);
          if (isClientError(err)) {
            alert(`这条批注没有从服务器删除：${err.message}。`);
          } else if (!confirm("服务器暂时连不上，只在本地移除这条批注？")) {
            return;
          }
        }
      }
      userNotes = userNotes.filter((n) => n.id !== target.id);
      persistUserNotes();
      indexUserNotes();
      renderUserNotes();
      refreshUserHighlights();
      const unsynced = userNotes.filter((n) => n.pending || n.dirty).length;
      setSync(unsynced ? "pending" : "online", unsynced ? `${unsynced} 条待同步` : "已同步");
      close();
    }
  });
  annotationEditor.addEventListener("click", (e) => {
    if (e.target === annotationEditor) close();
  });
  annotationEditor.addEventListener("cancel", (e) => {
    e.preventDefault();
    close();
  });

  annotationEditor.__open = open;

  exportNotes.addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(userNotes, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${currentPaper?.slug || "paper"}-annotations.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  importNotes.addEventListener("click", () => importNotesFile.click());
  importNotesFile.addEventListener("change", async () => {
    const file = importNotesFile.files?.[0];
    if (!file) return;
    try {
      const imported = JSON.parse(await file.text());
      if (!Array.isArray(imported)) throw new Error("not an array");
      const byId = new Map(userNotes.map((n) => [n.id, n]));
      for (const n of imported) {
        if (!n || !n.id || !n.page || !Array.isArray(n.rects)) continue;
        byId.set(n.id, {
          ...n,
          quote: typeof n.quote === "string" ? n.quote : "",
          note: typeof n.note === "string" ? n.note : "",
        });
      }
      userNotes = [...byId.values()];
      persistUserNotes();
      indexUserNotes();
      renderUserNotes();
      refreshUserHighlights();
    } catch (err) {
      alert(`导入失败：${err.message}`);
    } finally {
      importNotesFile.value = "";
    }
  });

  stage.addEventListener("contextmenu", (e) => {
    const data = getSelectionData();
    if (!data) return;
    e.preventDefault();
    selectionData = data;
    showSelectionMenu(e.clientX, e.clientY);
  });

  const maybeShowForSelection = (e) => {
    setTimeout(() => {
      const data = getSelectionData();
      if (!data) return;
      selectionData = data;
      const rect = window.getSelection()?.getRangeAt(0).getBoundingClientRect();
      const x = e.clientX || (rect ? rect.left + rect.width / 2 : window.innerWidth / 2);
      const y = e.clientY || (rect ? rect.bottom : 120);
      showSelectionMenu(x, y);
    }, 20);
  };
  stage.addEventListener("mouseup", maybeShowForSelection);
  stage.addEventListener("touchend", maybeShowForSelection, { passive: true });

  document.addEventListener("click", (e) => {
    if (!annotationMenu || annotationMenu.hidden) return;
    if (!annotationMenu.contains(e.target)) hideSelectionMenu();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      hideSelectionMenu();
      if (annotationEditor.open) annotationEditor.close();
    }
  });
  window.addEventListener("scroll", hideSelectionMenu, { passive: true });
}

function openAnnotationEditor(note, data) {
  if (!annotationEditor || !annotationEditor.__open) return;
  annotationEditor.__open(note, data);
}

async function openPdfWithRanges(url) {
  // PDF.js normally starts with a full GET to discover range support, which
  // defeats the point on a slow link: a 15 MB paper would load completely
  // before the first page. Do the probe ourselves (HEAD + first chunk) and
  // hand PDF.js a range transport so it fetches only what a visible page needs.
  const head = await fetch(url, { method: "HEAD", cache: "no-store" });
  if (!head.ok) throw new Error(`HEAD ${head.status}`);
  const total = Number(head.headers.get("content-length") || 0);
  const ranges = (head.headers.get("accept-ranges") || "").toLowerCase();
  if (!total || !ranges.includes("bytes")) throw new Error("no range support");

  const firstChunk = Math.min(total, 1 << 20);
  const first = await fetch(url, { headers: { Range: `bytes=0-${firstChunk - 1}` } });
  if (first.status !== 206) throw new Error("range ignored");
  const initial = new Uint8Array(await first.arrayBuffer());

  const transport = new pdfjsLib.PDFDataRangeTransport(total, initial, false);
  transport.requestDataRange = (begin, end) => {
    fetch(url, { headers: { Range: `bytes=${begin}-${end - 1}` } })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
      })
      .then((buf) => transport.onDataRange(begin, new Uint8Array(buf)))
      .catch((err) => console.warn("pdf range chunk failed", begin, end, err));
  };

  return pdfjsLib
    .getDocument({
      range: transport,
      length: total,
      disableAutoFetch: true,
      disableStream: true,
      useSystemFonts: true,
      rangeChunkSize: 256 * 1024,
    })
    .promise;
}

async function openPdf(source) {
  try {
    return await openPdfWithRanges(source);
  } catch (err) {
    console.warn("range transport unavailable, falling back", err);
    return pdfjsLib.getDocument({
      url: source,
      useSystemFonts: true,
      disableAutoFetch: true,
      disableRange: false,
      rangeChunkSize: 131072,
    }).promise;
  }
}

async function boot() {
  const params = new URLSearchParams(location.search);
  let slug = params.get("id");

  const res = await fetch("data/library.json", { cache: "no-store" });
  if (!res.ok) throw new Error(`library HTTP ${res.status}`);
  const lib = await res.json();
  const papers = lib.papers || [];
  if (!slug) slug = papers[0]?.slug;
  const paper = papers.find((p) => p.slug === slug);

  if (!paper) {
    stage.innerHTML = `<div class="pdf-error">没有找到这篇论文。回<a href="index.html">书架</a>看看。</div>`;
    return;
  }
  currentPaper = paper;

  document.title = `${paper.title} · Paper Shelf`;
  topTitle.textContent = paper.title;
  topTitle.title = paper.title;
  if (paper.source_url) {
    sourceLink.href = paper.source_url;
  } else {
    sourceLink.style.display = "none";
  }

  const pdfSources = [paper.annotated_pdf, paper.pdf, paper.pdf_fallback]
    .filter(Boolean)
    .filter((v, i, all) => all.indexOf(v) === i);
  const pdfUrl = pdfSources[0];
  if (pdfUrl) downloadLink.href = pdfUrl;
  if (!paper.annotated_pdf && pdfUrl) {
    downloadLabel.textContent = "原文 PDF";
    downloadLink.removeAttribute("download");
    downloadLink.setAttribute("target", "_blank");
    downloadLink.setAttribute("rel", "noreferrer");
  }
  pdfSourceUsed = pdfUrl || null;

  notes = [...(paper.highlights || [])].sort(
    (a, b) => a.page - b.page || (a.rects?.[0]?.[1] || 0) - (b.rects?.[0]?.[1] || 0)
  );
  notesCount.textContent = pad(notes.length);
  notesFabCount.textContent = pad(notes.length);
  notes.forEach((n, i) => (n.__index = i));
  notesByPage = notes.reduce((map, n) => {
    if (!map.has(n.page)) map.set(n.page, []);
    map.get(n.page).push(n);
    return map;
  }, new Map());

  userNotes = loadUserNotes(paper.slug);
  indexUserNotes();
  renderNotes();
  renderUserNotes();
  setupMobileNotes();
  setupPopover();
  setupAnnotationUI();
  hydrateSharedAnnotations();

  // Local copy first (same origin, byte ranges), then the pinned arXiv URL.
  let loadError = null;
  for (const source of pdfSources) {
    try {
      pdf = await openPdf(source);
      pdfSourceUsed = source;
      if (source !== pdfUrl) downloadLink.href = source;
      break;
    } catch (err) {
      loadError = err;
      console.warn("PDF source failed, trying next", source, err);
    }
  }
  if (!pdf) {
    console.error(loadError);
    stage.innerHTML = `<div class="pdf-error">PDF 加载失败：${esc(loadError?.message || "未知错误")}</div>`;
    return;
  }

  await buildPages();
  warmPdfCache();
}

function renderNotes() {
  notesList.innerHTML = notes
    .map((n, i) => {
      const k = kindOf(n);
      return `
      <button class="note-item" type="button" data-note="${i}">
        <span class="note-kind" data-kind="${esc(n.kind || "key")}">${k.cn} / ${k.en}</span>
        <span class="note-cn">${esc(n.translation)}</span>
        <span class="note-page">P.${String(n.page).padStart(2, "0")}</span>
      </button>`;
    })
    .join("");

  notesList.querySelectorAll(".note-item").forEach((el) => {
    el.addEventListener("click", () => jumpToNote(Number(el.dataset.note)));
  });
}

async function buildPages() {
  const loading = document.createElement("div");
  loading.className = "pdf-loading";
  const srcLabel = (pdfSourceUsed || "").startsWith("http") ? "按需从 arXiv 加载" : "本地 PDF · 分片加载";
  loading.innerHTML = `<span class="loading-dot"></span><span>PDF · ${pdf.numPages} 页 · ${srcLabel}</span>`;
  stage.append(loading);

  const first = await pdf.getPage(1);
  const base = first.getViewport({ scale: 1 });

  for (let n = 1; n <= pdf.numPages; n++) {
    const sheet = document.createElement("div");
    sheet.className = "page-sheet";
    sheet.dataset.page = n;
    sheet.style.aspectRatio = `${base.width} / ${base.height}`;
    const skeleton = document.createElement("div");
    skeleton.className = "page-skeleton";
    skeleton.innerHTML = `<span>P. ${String(n).padStart(2, "0")} / ${pdf.numPages}</span>`;
    sheet.append(skeleton);
    stage.append(sheet);

    const view = { n, sheet, rendered: false, rendering: false };
    views.push(view);
  }

  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const view = views.find((v) => v.sheet === entry.target);
        if (view) renderPage(view);
      }
    },
    { rootMargin: "1200px 0px" }
  );

  views.forEach((v) => io.observe(v.sheet));

  // First two pages immediately so the highlights are visible on open.
  renderPage(views[0]).then(() => loading.remove());
  if (views[1]) renderPage(views[1]);

  if (pendingJump !== null) {
    const target = pendingJump;
    pendingJump = null;
    setTimeout(() => jumpToNote(target), 80);
  }
}

async function renderPage(view) {
  if (view.rendered || view.rendering) return;
  view.rendering = true;
  try {
    const page = await pdf.getPage(view.n);
    view.page = page;
    const base = page.getViewport({ scale: 1 });
    view.baseWidth = base.width;
    const stageWidth = stage.clientWidth || 900;
    const targetWidth = Math.min(1000, Math.max(760, stageWidth));
    const scale = targetWidth / base.width;
    const viewport = page.getViewport({ scale });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    const ctx = canvas.getContext("2d", { alpha: false });
    await page.render({
      canvasContext: ctx,
      viewport,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
    }).promise;

    view.sheet.innerHTML = "";
    view.sheet.style.aspectRatio = "";
    view.sheet.append(canvas);

    const textLayerDiv = document.createElement("div");
    textLayerDiv.className = "text-layer";
    textLayerDiv.style.width = "100%";
    textLayerDiv.style.height = "100%";
    textLayerDiv.style.setProperty("--scale-factor", view.sheet.clientWidth / base.width);
    try {
      const textContent = await page.getTextContent();
      view.textContent = textContent;
      const textLayer = new pdfjsLib.TextLayer({
        textContentSource: textContent,
        container: textLayerDiv,
        viewport,
      });
      await textLayer.render();
      view.textLayer = textLayer;
      view.textLayerDiv = textLayerDiv;
      view.sheet.append(textLayerDiv);
    } catch (err) {
      console.warn("text layer failed", view.n, err);
    }

    const layer = document.createElement("div");
    layer.className = "hl-layer";
    layer.style.position = "absolute";
    layer.style.inset = "0";
    layer.style.pointerEvents = "none";

    for (const note of notesByPage.get(view.n) || []) {
      const pw = note.page_width || base.width;
      const ph = note.page_height || base.height;
      for (const r of note.rects || []) {
        const el = document.createElement("button");
        el.type = "button";
        el.className = "hl";
        el.dataset.note = note.__index;
        el.setAttribute("aria-label", `第 ${note.page} 页批注：${note.translation}`);
        el.style.left = `${(r[0] / pw) * 100}%`;
        el.style.top = `${(r[1] / ph) * 100}%`;
        el.style.width = `${((r[2] - r[0]) / pw) * 100}%`;
        el.style.height = `${((r[3] - r[1]) / ph) * 100}%`;
        el.addEventListener("click", (e) => {
          e.stopPropagation();
          showPopover(note, el);
        });
        layer.append(el);
      }
    }

    view.sheet.append(layer);

    const userLayer = document.createElement("div");
    userLayer.className = "user-hl-layer";
    userLayer.style.position = "absolute";
    userLayer.style.inset = "0";
    userLayer.style.pointerEvents = "none";
    userLayer.style.zIndex = "3";
    view.sheet.append(userLayer);
    drawUserHighlights(view.sheet);

    view.rendered = true;
  } catch (err) {
    console.error("page render failed", view.n, err);
  } finally {
    view.rendering = false;
  }
}

async function refreshTextLayers() {
  for (const view of views) {
    if (!view.rendered || !view.page || !view.textContent || !view.textLayerDiv) continue;
    const width = view.sheet.clientWidth;
    if (!width) continue;
    const scale = width / view.baseWidth;
    const viewport = view.page.getViewport({ scale });
    view.textLayerDiv.innerHTML = "";
    view.textLayerDiv.style.width = "100%";
    view.textLayerDiv.style.height = "100%";
    view.textLayerDiv.style.setProperty("--scale-factor", scale);
    try {
      const textLayer = new pdfjsLib.TextLayer({
        textContentSource: view.textContent,
        container: view.textLayerDiv,
        viewport,
      });
      await textLayer.render();
      view.textLayer = textLayer;
    } catch (err) {
      console.warn("text layer resize failed", view.n, err);
    }
  }
}

let textResizeTimer = null;
window.addEventListener("resize", () => {
  clearTimeout(textResizeTimer);
  textResizeTimer = setTimeout(refreshTextLayers, 220);
});

function jumpToNote(index) {
  const note = notes[index];
  if (!note) return;
  const sheet = stage.querySelector(`.page-sheet[data-page="${note.page}"]`);
  if (!sheet) {
    pendingJump = index;
    return;
  }
  hidePopover();
  setActiveNote(index);
  if (isMobileLayout() && window.__closeMobileNotes) {
    window.__closeMobileNotes();
  }
  sheet.scrollIntoView({ behavior: "smooth", block: "center" });
  setTimeout(() => sheet.querySelector(".hl, .user-hl")?.focus({ preventScroll: true }), 450);

  const flash = () => {
    const els = [...sheet.querySelectorAll(`.hl[data-note="${index}"]`)];
    if (!els.length) return false;
    els.forEach((el) => {
      el.classList.remove("flash");
      void el.offsetWidth;
      el.classList.add("flash");
    });
    return true;
  };

  if (!flash()) {
    let tries = 0;
    const timer = setInterval(() => {
      if (flash() || ++tries > 24) clearInterval(timer);
    }, 140);
  }
}

function setActiveNote(index) {
  notesList.querySelectorAll(".note-item").forEach((el) => {
    el.classList.toggle("is-active", Number(el.dataset.note) === index);
  });
}

function setupMobileNotes() {
  const wasOpen = () => notesPanel.classList.contains("is-open");
  const background = [document.querySelector(".reader-top"), stage, notesToggle].filter(Boolean);
  const setBackgroundInert = (on) => {
    // Only the drawer is interactive while it covers the page on mobile.
    background.forEach((el) => { el.inert = Boolean(on) && isMobileLayout(); });
  };
  const syncInert = () => {
    notesPanel.inert = isMobileLayout() && !wasOpen();
    setBackgroundInert(wasOpen());
  };
  const close = (restoreFocus = true) => {
    const hadFocus = wasOpen();
    notesPanel.classList.remove("is-open");
    notesBackdrop.hidden = true;
    notesToggle.setAttribute("aria-expanded", "false");
    document.body.classList.remove("notes-open");
    setBackgroundInert(false);
    if (isMobileLayout()) notesPanel.inert = true;
    if (restoreFocus && hadFocus) notesToggle.focus();
  };
  const open = () => {
    notesPanel.inert = false;
    notesPanel.classList.add("is-open");
    notesBackdrop.hidden = false;
    notesToggle.setAttribute("aria-expanded", "true");
    document.body.classList.add("notes-open");
    setBackgroundInert(true);
    setTimeout(() => notesClose.focus(), 60);
  };

  notesToggle.addEventListener("click", () => {
    if (wasOpen()) close();
    else open();
  });
  notesBackdrop.addEventListener("click", () => close());
  notesClose.addEventListener("click", () => close());
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && wasOpen()) close();
  });
  notesPanel.addEventListener("keydown", (e) => {
    if (e.key !== "Tab" || !wasOpen()) return;
    const focusables = [...notesPanel.querySelectorAll("button, [href], input, textarea, [tabindex]:not([tabindex='-1'])")]
      .filter((el) => !el.disabled && !el.hidden && el.offsetParent !== null);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
  window.addEventListener("resize", () => {
    if (!isMobileLayout()) {
      notesPanel.inert = false;
      setBackgroundInert(false);
      if (wasOpen()) close(false);
    } else {
      syncInert();
    }
  });
  syncInert();
  window.__closeMobileNotes = () => close(false);
}

function setupPopover() {
  popClose.addEventListener("click", hidePopover);
  pop.addEventListener("click", (e) => {
    if (e.target === pop) hidePopover();
  });
  pop.addEventListener("cancel", (e) => {
    e.preventDefault();
    hidePopover();
  });
  window.addEventListener("resize", hidePopover);
  window.addEventListener("scroll", hidePopover, { passive: true });
}

function showPopover(note, anchor) {
  const k = kindOf(note);
  popKind.textContent = `${k.cn} / ${k.en}`;
  popPage.textContent = `P.${String(note.page).padStart(2, "0")}`;
  popCn.textContent = note.translation;
  setActiveNote(note.__index);

  if (!pop.open) pop.showModal();

  const a = anchor.getBoundingClientRect();
  const p = pop.getBoundingClientRect();
  let left = a.left + a.width / 2 - p.width / 2;
  left = Math.max(14, Math.min(left, window.innerWidth - p.width - 14));
  let top = a.top - p.height - 12;
  if (top < 72) top = Math.min(a.bottom + 12, window.innerHeight - p.height - 14);
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
}

function hidePopover() {
  if (pop.open) pop.close();
}

function updateProgress() {
  const max = document.documentElement.scrollHeight - window.innerHeight;
  const pct = max > 0 ? Math.min(100, Math.max(0, (window.scrollY / max) * 100)) : 0;
  progress.style.width = `${pct}%`;
}

registerServiceWorker();

window.addEventListener("scroll", updateProgress, { passive: true });
window.addEventListener("resize", updateProgress);
updateProgress();

boot().catch((err) => {
  console.error(err);
  stage.innerHTML = `<div class="pdf-error">阅读器没有打开：${esc(err.message)}</div>`;
});
