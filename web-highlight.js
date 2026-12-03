/* Paper Shelf — local article highlighter with Chinese-only annotations. */
(() => {
  const SKIP =
    "script,style,noscript,textarea,select,option,svg,canvas,code,pre," +
    ".ps-toolbar,.ps-panel,.ps-dialog,.ps-hl";
  const KIND = {
    motivation: { cn: "动机", en: "MOTIVATION" },
    method: { cn: "方法", en: "METHOD" },
    finding: { cn: "发现", en: "FINDING" },
    key: { cn: "重点", en: "KEY POINT" },
  };
  const LIGATURES = {
    "\ufb00": "ff", "\ufb01": "fi", "\ufb02": "fl", "\ufb03": "ffi",
    "\ufb04": "ffl", "\ufb05": "st", "\ufb06": "st",
  };
  const QUOTES = {
    "\u2018": "'", "\u2019": "'", "\u201a": "'", "\u201b": "'",
    "\u201c": '"', "\u201d": '"', "\u201e": '"', "\u201f": '"',
    "\u2013": "-", "\u2014": "-", "\u2212": "-", "\u00ad": "",
    "\u00a0": " ", "\u2009": " ", "\u200a": " ", "\u202f": " ",
    "\u200b": "",
  };

  let notes = [];
  let dialog = null;
  let panel = null;
  let dialogKind = null;
  let dialogMeta = null;
  let dialogCn = null;

  function normChar(ch) {
    ch = LIGATURES[ch] || ch;
    ch = QUOTES[ch] || ch;
    ch = ch.normalize ? ch.normalize("NFKC") : ch;
    return ch;
  }

  function normText(s) {
    let out = "";
    for (const ch of s) {
      const n = normChar(ch);
      if (!n) continue;
      if (/\s/.test(n)) {
        if (!out.endsWith(" ")) out += " ";
      } else {
        out += n;
      }
    }
    return out.trim().toLowerCase();
  }

  function pickRoot() {
    const candidates = [...document.querySelectorAll("article, main, [role='main']")];
    candidates.sort((a, b) => (b.innerText || "").length - (a.innerText || "").length);
    return candidates[0] || document.body;
  }

  function buildIndex(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        const p = node.parentElement;
        if (!p || p.closest(SKIP)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let text = "";
    const map = [];
    let node;
    while ((node = walker.nextNode())) {
      const s = node.nodeValue;
      for (let i = 0; i < s.length; i++) {
        const n = normChar(s[i]);
        if (!n) continue;
        if (/\s/.test(n)) {
          if (text.endsWith(" ")) continue;
          text += " ";
          map.push({ node, start: i, end: i + 1 });
        } else {
          for (const c of n) {
            text += c;
            map.push({ node, start: i, end: i + 1 });
          }
        }
      }
    }
    return { text: text.toLowerCase(), map };
  }

  function wrapQuote(quote, id) {
    const root = pickRoot();
    const { text, map } = buildIndex(root);
    const q = normText(quote);
    if (!q) return false;
    const at = text.indexOf(q);
    if (at < 0) {
      console.warn("[Paper Shelf] quote not found:", quote.slice(0, 80));
      return false;
    }
    const byNode = new Map();
    for (let i = at; i < at + q.length; i++) {
      const m = map[i];
      if (!m || m.start === m.end) continue;
      const g = byNode.get(m.node) || { node: m.node, start: m.start, end: m.end };
      g.start = Math.min(g.start, m.start);
      g.end = Math.max(g.end, m.end);
      byNode.set(m.node, g);
    }
    const groups = [...byNode.values()].sort((a, b) => {
      if (a.node === b.node) return b.start - a.start;
      const pos = a.node.compareDocumentPosition(b.node);
      return pos & Node.DOCUMENT_POSITION_FOLLOWING ? 1 : -1;
    });

    for (const g of groups) {
      let n = g.node;
      const len = n.nodeValue.length;
      const start = Math.max(0, Math.min(g.start, len));
      const end = Math.max(start, Math.min(g.end, len));
      if (end <= start) continue;
      if (end < n.nodeValue.length) n.splitText(end);
      if (start > 0) n = n.splitText(start);
      const mark = document.createElement("mark");
      mark.className = "ps-hl";
      mark.dataset.id = String(id);
      mark.tabIndex = 0;
      mark.setAttribute("role", "button");
      mark.setAttribute("aria-label", "查看中文批注");
      n.parentNode.insertBefore(mark, n);
      mark.appendChild(n);
    }
    return true;
  }

  function kindOf(n) {
    return KIND[n.kind] || KIND.key;
  }

  function setupUI() {
    const bar = document.createElement("div");
    bar.className = "ps-toolbar";
    const count = notes.length;
    const origin = (window.__PS_PAPER__ && window.__PS_PAPER__.origin) || "";
    bar.innerHTML = `
      <a class="ps-home" href="${origin}/index.html">← 书架</a>
      <span class="ps-sep"></span>
      <button class="ps-count" type="button">${count ? count + " 条中文批注" : "原文"}</button>`;
    document.body.append(bar);

    panel = document.createElement("div");
    panel.className = "ps-panel";
    panel.hidden = true;
    panel.innerHTML = `<p class="ps-panel-title">重点批注</p><p class="ps-panel-hint">高亮是原文，点开只显示中文翻译。</p>`;
    notes.forEach((n, i) => {
      const k = kindOf(n);
      const b = document.createElement("button");
      b.className = "ps-panel-item";
      b.type = "button";
      b.innerHTML = `<span class="ps-kind" data-kind="${n.kind || "key"}">${k.cn} / ${k.en}</span><span class="ps-cn">${escapeHtml(n.translation)}</span>`;
      b.addEventListener("click", () => {
        panel.hidden = true;
        const mark = document.querySelector(`.ps-hl[data-id="${i}"]`);
        if (mark) {
          mark.scrollIntoView({ behavior: "smooth", block: "center" });
          mark.classList.remove("ps-flash");
          void mark.offsetWidth;
          mark.classList.add("ps-flash");
        }
      });
      panel.append(b);
    });
    document.body.append(panel);

    bar.querySelector(".ps-count").addEventListener("click", () => {
      panel.hidden = !panel.hidden;
    });

    dialog = document.createElement("dialog");
    dialog.className = "ps-dialog";
    dialog.innerHTML = `
      <button class="ps-dialog-close" type="button" aria-label="关闭">×</button>
      <div class="ps-dialog-meta"><span class="ps-dialog-kind"></span><span class="ps-dialog-page"></span></div>
      <p class="ps-dialog-cn"></p>`;
    document.body.append(dialog);
    dialogKind = dialog.querySelector(".ps-dialog-kind");
    dialogMeta = dialog.querySelector(".ps-dialog-page");
    dialogCn = dialog.querySelector(".ps-dialog-cn");
    dialog.querySelector(".ps-dialog-close").addEventListener("click", closeDialog);
    dialog.addEventListener("click", (e) => {
      if (e.target === dialog) closeDialog();
    });
    dialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      closeDialog();
    });

    document.addEventListener("click", (e) => {
      const mark = e.target.closest(".ps-hl");
      if (!mark) return;
      e.preventDefault();
      e.stopPropagation();
      const n = notes[Number(mark.dataset.id)];
      if (n) showDialog(n, mark);
    });
    document.addEventListener("keydown", (e) => {
      const mark = e.target.closest(".ps-hl");
      if (!mark || !["Enter", " "].includes(e.key)) return;
      e.preventDefault();
      const n = notes[Number(mark.dataset.id)];
      if (n) showDialog(n, mark);
    });
  }

  function showDialog(note, anchor) {
    const k = kindOf(note);
    dialogKind.textContent = `${k.cn} / ${k.en}`;
    dialogMeta.textContent = note.page ? `P.${String(note.page).padStart(2, "0")}` : "WEB";
    dialogCn.textContent = note.translation;
    if (!dialog.open) dialog.showModal();

    const a = anchor.getBoundingClientRect();
    const r = dialog.getBoundingClientRect();
    let left = a.left + a.width / 2 - r.width / 2;
    left = Math.max(14, Math.min(left, window.innerWidth - r.width - 14));
    let top = a.top - r.height - 12;
    if (top < 72) top = Math.min(a.bottom + 12, window.innerHeight - r.height - 14);
    dialog.style.left = `${left}px`;
    dialog.style.top = `${top}px`;
  }

  function closeDialog() {
    if (dialog && dialog.open) dialog.close();
  }

  function escapeHtml(s = "") {
    return String(s)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  async function boot() {
    try {
      const meta = window.__PS_PAPER__ || {};
      const url = meta.highlightsUrl || "../highlights.json";
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) throw new Error(`highlights.json HTTP ${res.status}`);
      notes = await res.json();
      if (!Array.isArray(notes)) notes = notes.highlights || [];
      notes.forEach((n, i) => wrapQuote(n.quote, i));
      setupUI();
    } catch (err) {
      console.warn("[Paper Shelf] no highlights:", err.message);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
