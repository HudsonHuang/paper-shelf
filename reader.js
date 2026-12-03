import * as pdfjsLib from "./assets/pdfjs/pdf.min.mjs";

pdfjsLib.GlobalWorkerOptions.workerSrc = "./assets/pdfjs/pdf.worker.min.mjs";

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
const annotationStoragePrefix = "paper-shelf:annotations:v1:";
const MOBILE_QUERY = "(max-width: 900px), (max-height: 500px) and (pointer: coarse), (pointer: coarse) and (orientation: landscape)";
const API_BASE = "https://paper-shelf-api.hudsonhuang.workers.dev";
const isMobileLayout = () => window.matchMedia(MOBILE_QUERY).matches;
const views = [];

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
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(API_BASE + path, {
      ...options,
      signal: controller.signal,
      headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

async function hydrateSharedAnnotations() {
  if (!currentPaper) return;
  try {
    const data = await apiRequest(`/api/annotations?paper=${encodeURIComponent(currentPaper.slug)}`);
    if (Array.isArray(data.annotations)) {
      const merged = new Map(data.annotations.map((n) => [n.id, n]));
      // Keep anything added while the request was in flight.
      for (const note of userNotes) if (!merged.has(note.id)) merged.set(note.id, note);
      userNotes = [...merged.values()].map((n) => ({
        ...n,
        quote: typeof n.quote === "string" ? n.quote : "",
        note: typeof n.note === "string" ? n.note : "",
      }));
      persistUserNotes();
      indexUserNotes();
      renderUserNotes();
      refreshUserHighlights();
      setSync("online", "已同步");
    }
  } catch (err) {
    console.warn("shared annotations unavailable", err);
    setSync("offline", "离线");
  }
}

function indexUserNotes() {
  userNotes.sort((a, b) => a.page - b.page || (a.rects?.[0]?.[1] || 0) - (b.rects?.[0]?.[1] || 0));
  userNotesByPage = new Map();
  for (const note of userNotes) {
    if (!userNotesByPage.has(note.page)) userNotesByPage.set(note.page, []);
    userNotesByPage.get(note.page).push(note);
  }
}

function renderUserNotes() {
  userCount.textContent = pad(userNotes.length);
  userNotesBox.hidden = false;
  if (!userNotes.length) {
    userNotesList.innerHTML = `<p class="user-note-empty">还没有自己的标注。选中正文，右键或点浮动按钮即可高亮。</p>`;
    return;
  }
  userNotesList.innerHTML = userNotes
    .map((n, i) => {
      const quote = n.quote || "";
      const q = quote.length > 120 ? `${quote.slice(0, 119)}…` : quote;
      const body = n.note ? esc(n.note) : `<span class="user-note-empty">（无文字批注）</span>`;
      return `
        <button class="user-note-item" type="button" data-user-note="${i}">
          <span class="user-note-quote">${esc(q)}</span>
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
      el.title = note.note || "我的标注";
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
  return { page: Number(sheet.dataset.page), rects, quote };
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
    if (data) openAnnotationEditor(null, data);
  });

  annotationEditor = document.createElement("dialog");
  annotationEditor.className = "annotation-editor";
  annotationEditor.innerHTML = `
    <p class="eyebrow">MY ANNOTATION</p>
    <h3>我的标注</h3>
    <blockquote class="annotation-quote"></blockquote>
    <label for="annotation-note">批注（可选）</label>
    <textarea id="annotation-note" placeholder="写下你的想法…"></textarea>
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

  const open = (note, data) => {
    editing = note;
    draft = data;
    annotationEditor.querySelector(".annotation-quote").textContent = note ? note.quote : data.quote;
    annotationEditor.querySelector("#annotation-note").value = note?.note || "";
    const del = annotationEditor.querySelector('[data-action="delete"]');
    del.hidden = !note;
    if (!annotationEditor.open) annotationEditor.showModal();
    setTimeout(() => annotationEditor.querySelector("#annotation-note").focus(), 50);
  };

  annotationEditor.addEventListener("click", async (e) => {
    const action = e.target.closest("[data-action]")?.dataset.action;
    if (action === "cancel") close();
    if (action === "save") {
      const noteText = annotationEditor.querySelector("#annotation-note").value.trim();
      if (editing) {
        editing.note = noteText;
        editing.updatedAt = new Date().toISOString();
        if (!editing.id.startsWith("u-")) {
          try {
            await apiRequest(`/api/annotations/${encodeURIComponent(editing.id)}`, {
              method: "PATCH",
              body: JSON.stringify({ note: noteText }),
            });
            setSync("online", "已同步");
          } catch (err) {
            console.warn("shared update failed", err);
            setSync("offline", "离线");
            alert("共享服务器暂时不可用，修改已保留在本机。");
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
          setSync("online", "已同步");
        } catch (err) {
          console.warn("shared save failed", err);
          userNotes.push(localNote);
          setSync("offline", "离线");
          alert("共享服务器暂时不可用，标注已暂存在本机。");
        }
      }
      persistUserNotes();
      indexUserNotes();
      renderUserNotes();
      refreshUserHighlights();
      close();
      window.getSelection()?.removeAllRanges();
    }
    if (action === "delete" && editing) {
      const target = editing;
      if (!target.id.startsWith("u-")) {
        try {
          await apiRequest(`/api/annotations/${encodeURIComponent(target.id)}`, { method: "DELETE" });
          setSync("online", "已同步");
        } catch (err) {
          console.warn("shared delete failed", err);
          setSync("offline", "离线");
          alert("共享服务器暂时不可用，本机标注已移除。");
        }
      }
      userNotes = userNotes.filter((n) => n.id !== target.id);
      persistUserNotes();
      indexUserNotes();
      renderUserNotes();
      refreshUserHighlights();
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

  const pdfUrl = paper.annotated_pdf || paper.pdf;
  if (pdfUrl) downloadLink.href = pdfUrl;
  if (!paper.annotated_pdf && pdfUrl) {
    downloadLabel.textContent = "原文 PDF";
    downloadLink.removeAttribute("download");
    downloadLink.setAttribute("target", "_blank");
    downloadLink.setAttribute("rel", "noreferrer");
  }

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

  try {
    pdf = await pdfjsLib.getDocument({ url: paper.pdf, useSystemFonts: true }).promise;
  } catch (err) {
    console.error(err);
    stage.innerHTML = `<div class="pdf-error">PDF 加载失败：${esc(err.message)}</div>`;
    return;
  }

  await buildPages();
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
  loading.innerHTML = `<span class="loading-dot"></span><span>PDF · ${pdf.numPages} 页 · ${currentPaper?.remote_pdf ? "按需从 arXiv 加载" : "正在铺开"}</span>`;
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
  const syncInert = () => {
    notesPanel.inert = isMobileLayout() && !wasOpen();
  };
  const close = (restoreFocus = true) => {
    const hadFocus = wasOpen();
    notesPanel.classList.remove("is-open");
    notesBackdrop.hidden = true;
    notesToggle.setAttribute("aria-expanded", "false");
    document.body.classList.remove("notes-open");
    if (isMobileLayout()) notesPanel.inert = true;
    if (restoreFocus && hadFocus) notesToggle.focus();
  };
  const open = () => {
    notesPanel.inert = false;
    notesPanel.classList.add("is-open");
    notesBackdrop.hidden = false;
    notesToggle.setAttribute("aria-expanded", "true");
    document.body.classList.add("notes-open");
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
  window.addEventListener("resize", () => {
    if (!isMobileLayout()) {
      notesPanel.inert = false;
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

window.addEventListener("scroll", updateProgress, { passive: true });
window.addEventListener("resize", updateProgress);
updateProgress();

boot().catch((err) => {
  console.error(err);
  stage.innerHTML = `<div class="pdf-error">阅读器没有打开：${esc(err.message)}</div>`;
});
