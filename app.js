const libraryEl = document.querySelector("#library");
const tableView = document.querySelector("#table-view");
const tableBody = document.querySelector("#table-body");
const tableTotal = document.querySelector("#table-total");
const tagFilter = document.querySelector("#tag-filter");
const countEl = document.querySelector("#paper-count");
const lightbox = document.querySelector("#lightbox");
const lightboxImg = document.querySelector("#lightbox-img");
const lightboxCap = document.querySelector("#lightbox-cap");
const lightboxClose = document.querySelector(".lightbox-close");
const viewButtons = [...document.querySelectorAll(".view-btn")];
const tableBack = document.querySelector("#table-back");
const tableRotate = document.querySelector("#table-rotate");
const VIEW_KEY = "paper-shelf-view";

const TAG_ORDER = [
  "去除 VAE / VAE 联合训练",
  "GRPO",
  "MoE",
  "Infra",
  "Attention",
  "多模态模型结构",
  "多模态观点",
  "VAE / Codec / Token",
  "音乐生成模型结构",
  "Condition Scaling",
];

const SUMMARY = [
  { key: "problem", num: "01 / 麻烦", title: "这篇想解决什么" },
  { key: "approach", num: "02 / 办法", title: "他们的办法" },
  { key: "edge", num: "03 / 对比", title: "比以前好在哪" },
  { key: "limits", num: "04 / 边界", title: "局限与用处" },
];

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

function authorLine(p) {
  const a = Array.isArray(p.authors) ? p.authors : (p.authors ? [p.authors] : []);
  if (!a.length) return "";
  const shown = a.slice(0, 3).join(", ");
  const more = a.length > 3 ? ` 等 ${a.length} 人` : "";
  return `${shown}${more}`;
}

function readHrefFor(p) {
  return p.type === "web" ? p.web : `reader.html?id=${encodeURIComponent(p.slug)}`;
}

function dateLabel(p) {
  return String(p.date || p.year || "—").replaceAll("-", ".");
}

function clip140(s = "") {
  return String(s).length > 140 ? `${String(s).slice(0, 139)}…` : String(s);
}

function figureTile(fig, i) {
  const preview = fig.thumb || fig.src;
  return `
    <button class="figure-tile" type="button" data-fig="${i}" data-full="${esc(fig.src)}" data-fallback="${esc(fig.fallback || fig.thumb || "")}" aria-label="查看图 ${fig.num || i + 1}">
      <span class="figure-tag">FIG. ${pad(fig.num || i + 1)}</span>
      <img src="${esc(preview)}" alt="Figure ${esc(fig.num || i + 1)}" loading="${i < 2 ? "eager" : "lazy"}" />
    </button>`;
}

function paperTemplate(p) {
  const figures = p.figures || [];
  const nHl = (p.highlights || []).length;
  const summary = p.summary || {};
  const tag = p.tag ? `<span class="tag">${esc(p.tag)}</span>` : "";
  const source = p.source_url
    ? `<a href="${esc(p.source_url)}" target="_blank" rel="noreferrer">${p.type === "web" ? "原文网页" : "arXiv:" + esc(p.arxiv_id || "")} ↗</a>`
    : "";
  const readHref = readHrefFor(p);
  const readLabel = p.type === "web" ? `WEB<br/>${pad(nHl)} 条批注` : `PDF<br/>${pad(nHl)} 条批注`;
  const deckLabel = p.type === "web"
    ? `原文配图 · ${pad(figures.length)}`
    : `正文图片 · ${pad(figures.length)} / 附录已排除`;

  const blocks = SUMMARY.map((s) => `
    <section class="summary-block">
      <span class="index">${s.num}</span>
      <h3>${s.title}</h3>
      <p>${summary[s.key] || ""}</p>
    </section>`).join("");

  const deck = figures.length
    ? `<div class="deck">
        <div class="figure-track" tabindex="0" aria-label="论文正文图片，可横向滚动">
          ${figures.map(figureTile).join("")}
        </div>
        <button class="deck-nav prev" type="button" aria-label="向前翻图">‹</button>
        <button class="deck-nav next" type="button" aria-label="向后翻图">›</button>
        <div class="deck-bar">
          <span>${deckLabel}</span>
          <span class="deck-hint">横向滑动查看
            <svg viewBox="0 0 24 8" fill="none" aria-hidden="true"><path d="M0 4h22M18 1l4 3-4 3" stroke="currentColor" stroke-width="1.2"/></svg>
          </span>
        </div>
      </div>`
    : `<div class="deck deck-empty">
        <span class="empty-mark">TEXT ONLY</span>
        <p>这是一篇观点 / 立场型论文，正文没有配图。<br/>下面直接读摘要。</p>
      </div>`;

  return `
  <article class="paper-entry" data-slug="${esc(p.slug)}">
    ${deck}

    <div class="paper-copy">
      <div class="read-dot-wrap">
        <a class="read-dot" href="${readHref}" aria-label="打开论文（含中文批注）" title="打开论文">
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M7 17 17 7M9 7h8v8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </a>
        <span class="read-dot-label">${readLabel}</span>
      </div>

      <div class="paper-meta">
        <span class="venue">${esc(p.venue || "arXiv")}</span>
        <span class="meta-sep" aria-hidden="true">·</span>
        <span class="paper-date">${esc(dateLabel(p))}</span>
        ${tag ? `<span class="meta-divider" aria-hidden="true"></span><div class="tag-row">${tag}</div>` : ""}
      </div>

      <h2 class="paper-title">${esc(p.title)}</h2>
      ${p.subtitle ? `<p class="paper-subtitle">${esc(p.subtitle)}</p>` : ""}
      <p class="byline">${esc(authorLine(p))}${p.pages ? ` · ${p.pages} 页` : ""}</p>
      ${p.tldr ? `<p class="tldr">${p.tldr}</p>` : ""}

      <div class="summary-grid">${blocks}</div>

      <div class="paper-foot">
        <span class="foot-left"><span class="foot-dot"></span>正文图 ${pad(figures.length)} 张 · 高亮 ${pad(nHl)} 处</span>
        ${source}
      </div>
    </div>
  </article>`;
}

function yearOf(p) {
  const d = String(p.date || p.year || "");
  return /^\d{4}/.test(d) ? d.slice(0, 4) : "未标年份";
}

function yearMarker(year) {
  return `
    <div class="year-marker" aria-label="${esc(year)} 年">
      <span class="year-num">${esc(year)}</span>
      <svg class="year-line" viewBox="0 0 320 14" fill="none" aria-hidden="true">
        <path d="M3 9.5C45 6.5 86 8.8 128 7.6C170 6.4 210 9.1 252 7.4C274 6.6 294 7.2 317 9.2" stroke="currentColor" stroke-width="3" stroke-linecap="round"/>
      </svg>
    </div>`;
}

function renderShelf(papers) {
  const groups = new Map();
  for (const p of papers) {
    const year = yearOf(p);
    if (!groups.has(year)) groups.set(year, []);
    groups.get(year).push(p);
  }
  return [...groups.entries()]
    .map(([year, items]) => `
      <section class="year-group" data-year="${esc(year)}">
        ${yearMarker(year)}
        ${items.map(paperTemplate).join("")}
      </section>`)
    .join("");
}

function setupDeck(entry) {
  const track = entry.querySelector(".figure-track");
  const prev = entry.querySelector(".deck-nav.prev");
  const next = entry.querySelector(".deck-nav.next");
  if (!track || !prev || !next) return;

  const update = () => {
    const max = track.scrollWidth - track.clientWidth;
    prev.disabled = track.scrollLeft <= 4;
    next.disabled = track.scrollLeft >= max - 4 || max <= 4;
  };

  prev.addEventListener("click", () => track.scrollBy({ left: -track.clientWidth * 0.72, behavior: "smooth" }));
  next.addEventListener("click", () => track.scrollBy({ left: track.clientWidth * 0.72, behavior: "smooth" }));
  track.addEventListener("scroll", update, { passive: true });
  if ("ResizeObserver" in window) new ResizeObserver(update).observe(track);
  requestAnimationFrame(update);
}

function setupLightbox() {
  let lastFocus = null;
  // Everything behind the lightbox is made inert so Tab cannot wander into it.
  const pageShell = [document.querySelector(".masthead"), document.querySelector("main"), document.querySelector(".site-foot")].filter(Boolean);
  lightbox.setAttribute("role", "dialog");
  lightbox.setAttribute("aria-modal", "true");
  lightbox.setAttribute("aria-label", "图片查看");
  const tiles = [...document.querySelectorAll(".figure-tile")];
  tiles.forEach((tile) => {
    tile.addEventListener("click", () => {
      lastFocus = tile;
      const img = tile.querySelector("img");
      const figIndex = Number(tile.dataset.fig);
      const entry = tile.closest(".paper-entry");
      const slug = entry?.dataset.slug;
      const paper = window.__LIBRARY__?.papers.find((p) => p.slug === slug);
      const fig = paper?.figures?.[figIndex];
      lightboxImg.onerror = () => {
        if (tile.dataset.fallback && !lightboxImg.src.endsWith(tile.dataset.fallback)) {
          lightboxImg.src = tile.dataset.fallback;
        }
      };
      lightboxImg.src = tile.dataset.full || img.src;
      lightboxImg.alt = img.alt;
      const label = fig?.label || `Figure ${figIndex + 1}`;
      const rawCaption = (fig?.caption || "").replace(/^figure\s*[a-z]?\d+[a-z]?[.:]?\s*/i, "");
      lightboxCap.textContent = fig ? `${label} · ${rawCaption}` : img.alt;
      lightbox.hidden = false;
      document.body.style.overflow = "hidden";
      pageShell.forEach((el) => { el.inert = true; });
      lightboxClose.focus();
    });
  });

  const close = () => {
    lightbox.hidden = true;
    pageShell.forEach((el) => { el.inert = false; });
    lightboxImg.removeAttribute("src");
    lightboxImg.onerror = null;
    document.body.style.overflow = "";
    if (lastFocus) lastFocus.focus();
  };
  lightboxClose.addEventListener("click", close);
  lightbox.addEventListener("click", (e) => {
    if (e.target === lightbox) close();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !lightbox.hidden) close();
    if (e.key === "Tab" && !lightbox.hidden) {
      const focusables = [...lightbox.querySelectorAll("button, [href], [tabindex]:not([tabindex='-1'])")];
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });
}

function sortForShelf(papers) {
  return [...papers].sort((a, b) => {
    const byDate = String(b.date || b.year || "").localeCompare(String(a.date || a.year || ""));
    return byDate || String(b.title || "").localeCompare(String(a.title || ""));
  });
}

function tableRow(p) {
  const tag = p.tag
    ? `<span class="tag-badge">${esc(p.tag)}</span>`
    : `<span class="tag-badge is-untagged">—</span>`;
  return `
    <tr data-tag="${esc(p.tag || "__none__")}">
      <td><span class="table-time">${esc(dateLabel(p))}</span></td>
      <td>${tag}</td>
      <td>
        <span class="table-name">${esc(p.title)}</span>
        ${p.subtitle ? `<span class="table-subtitle">${esc(p.subtitle)}</span>` : ""}
      </td>
      <td><a class="table-link" href="${readHrefFor(p)}">打开 ↗</a></td>
      <td><p class="table-copy">${esc(clip140(p.goal || ""))}</p></td>
      <td><p class="table-copy">${esc(clip140(p.method || ""))}</p></td>
    </tr>`;
}

function renderTable(papers, filter = "all") {
  const rows = papers.filter((p) => {
    if (filter === "all") return true;
    if (filter === "__none__") return !p.tag;
    return p.tag === filter;
  });
  tableBody.innerHTML = rows.map(tableRow).join("");
  tableTotal.textContent = String(rows.length);
}

function setupTableView(papers) {
  const counts = new Map();
  for (const p of papers) {
    const key = p.tag || "__none__";
    counts.set(key, (counts.get(key) || 0) + 1);
  }

  const chips = [
    `<button class="tag-chip is-active" type="button" data-tag="all" aria-pressed="true">全部<span class="count">${papers.length}</span></button>`,
    ...TAG_ORDER.filter((tag) => counts.get(tag)).map(
      (tag) => `<button class="tag-chip" type="button" data-tag="${esc(tag)}" aria-pressed="false">${esc(tag)}<span class="count">${counts.get(tag)}</span></button>`
    ),
    ...(counts.get("__none__")
      ? [`<button class="tag-chip" type="button" data-tag="__none__" aria-pressed="false">未归类<span class="count">${counts.get("__none__")}</span></button>`]
      : []),
  ];
  tagFilter.innerHTML = chips.join("");

  let activeTag = "all";
  tagFilter.addEventListener("click", (e) => {
    const btn = e.target.closest(".tag-chip");
    if (!btn) return;
    activeTag = btn.dataset.tag;
    tagFilter.querySelectorAll(".tag-chip").forEach((el) => {
      el.classList.toggle("is-active", el === btn);
      el.setAttribute("aria-pressed", el === btn ? "true" : "false");
    });
    renderTable(papers, activeTag);
  });

  renderTable(papers, activeTag);
}

function isMobileTable() {
  return window.matchMedia("(max-width: 900px), (max-height: 500px) and (pointer: coarse), (pointer: coarse) and (orientation: landscape)").matches;
}

async function enterTableLandscape() {
  if (!isMobileTable()) return;
  document.body.classList.add("table-open");
  try {
    if (!document.fullscreenElement && tableView.requestFullscreen) {
      await tableView.requestFullscreen({ navigationUI: "hide" });
    }
  } catch (_) {}
  try {
    if (screen.orientation && screen.orientation.lock) {
      await screen.orientation.lock("landscape");
    }
  } catch (_) {}
}

function exitTableLandscape() {
  document.body.classList.remove("table-open");
  try {
    if (document.fullscreenElement) document.exitFullscreen();
  } catch (_) {}
  try {
    if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock();
  } catch (_) {}
}

function setupViewToggle() {
  const setView = (view, persist = true, interactive = false) => {
    const isTable = view === "table";
    libraryEl.hidden = isTable;
    tableView.hidden = !isTable;
    viewButtons.forEach((btn) => {
      const active = btn.dataset.view === view;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    if (isTable && isMobileTable()) {
      document.body.classList.add("table-open");
      document.querySelector(".masthead")?.setAttribute("inert", "");
      document.querySelector(".section-head")?.setAttribute("inert", "");
      document.querySelector(".site-foot")?.setAttribute("inert", "");
      if (interactive) enterTableLandscape();
      if (interactive) setTimeout(() => tableBack?.focus(), 50);
    } else {
      document.body.classList.remove("table-open");
      exitTableLandscape();
      document.querySelector(".masthead")?.removeAttribute("inert");
      document.querySelector(".section-head")?.removeAttribute("inert");
      document.querySelector(".site-foot")?.removeAttribute("inert");
      if (interactive) setTimeout(() => viewButtons[0]?.focus(), 50);
    }
    if (persist) {
      try { localStorage.setItem(VIEW_KEY, view); } catch (_) {}
    }
  };

  viewButtons.forEach((btn) => {
    btn.addEventListener("click", () => setView(btn.dataset.view, true, true));
  });
  tableBack?.addEventListener("click", () => setView("cards", true, true));
  if (tableRotate && !(screen.orientation && screen.orientation.lock)) {
    // iOS Safari cannot lock orientation: be honest about what the button does.
    tableRotate.textContent = "全屏";
    tableRotate.title = "展开为全屏表格；横屏请手动旋转设备";
    tableRotate.setAttribute("aria-label", "展开为全屏表格");
  }
  tableRotate?.addEventListener("click", () => enterTableLandscape());

  let saved = null;
  try { saved = localStorage.getItem(VIEW_KEY); } catch (_) {}
  setView(saved === "table" ? "table" : "cards", false);

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && document.body.classList.contains("table-open")) {
      setView("cards", true, true);
    }
  });
  document.addEventListener("fullscreenchange", () => {
    if (!document.fullscreenElement && document.body.classList.contains("table-open")) {
      // Keep the readable full-screen surface even if the browser exits
      // fullscreen; the explicit back button still works.
    }
  });
}

async function boot() {
  try {
    const res = await fetch("data/library.json", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const lib = await res.json();
    window.__LIBRARY__ = lib;
    const papers = sortForShelf(lib.papers || []);
    countEl.textContent = `${pad(papers.length)} 篇`;

    if (!papers.length) {
      libraryEl.innerHTML = `<div class="empty-card">书架还是空的。把一篇 PDF 交给入库脚本，它就会出现在这里。</div>`;
      return;
    }

    libraryEl.innerHTML = renderShelf(papers);
    document.querySelectorAll(".paper-entry").forEach(setupDeck);
    setupLightbox();
    setupTableView(papers);
    setupViewToggle();
  } catch (err) {
    console.error(err);
    libraryEl.innerHTML = `<div class="empty-card">书架没有加载成功：${esc(err.message)}</div>`;
  }
}

boot();
