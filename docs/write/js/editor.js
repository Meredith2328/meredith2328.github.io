import { CATS, TAGS, VIEW_ORDER } from "./constants.js";
import { $, $$, esc, pad, today, nowHM, clock, relTime, copyText, toast } from "./utils.js";
import { getPlatform } from "./platform.js";
import {
  cleanSlug, cleanCat, autoSlug, slugOf, catOf, srcOf, pathOf, fmLines, buildFile, effectiveView,
} from "./frontmatter.js";
import { inline, renderMarkdown, proseCount, firstHeading, autoPreview, imgPh } from "./markdown.js";
import { store, state, allDrafts, saveNow, touch, setDraftBlogPublish } from "./store.js";
import { assetUrl, assetThumb, sizeLabel, assetsForDraft, openImages } from "./images.js";
import { renderDrafts, setMenu, resetSearch } from "./drafts.js";
import { preparePublishReview } from "./connectors/gh-pr.js";
import {
  renderConnectorsSheet, renderExportConnectors, renderMoreSummary, prepareRemoteSheet,
} from "./connectors/registry.js";
import { refreshSitePreview, syncSitePreviewTheme, renderMathIn } from "./site-preview.js";

const _edCoarse = window.matchMedia ? matchMedia("(pointer: coarse)") : { matches: false };
let _derivedRaf = 0;
let _openSheet = null;
let _maxH = 0;
let _vvFitH = 0;
let _vvFitW = 0;
let _bodyCaretTimer = 0;
let _bodyInputSnapshot = null;
let _bodyCompositionSnapshot = null;
let _fixingBodyInput = false;

export function syncStageUi(refreshPublishSheet) {
  const cur = state.cur;
  if (!cur) return;
  const staged = !!cur.blogPublish;
  const chip = $("#btn-stage-blog");
  if (chip) {
    chip.setAttribute("aria-pressed", String(staged));
    chip.textContent = staged ? "☑ 待发博客" : "☐ 仅本地";
  }
  const metaSw = $("#f-blog-pub");
  if (metaSw) metaSw.checked = staged;
  renderExportConnectors();
  renderMoreSummary();
  if (refreshPublishSheet) {
    const pubSheet = $("#sheet-publish");
    if (pubSheet && pubSheet.classList.contains("is-open")) {
      preparePublishReview({ forceRefresh: false });
    }
  }
}

function catList() {
  const list = CATS.slice();
  (window.__pilogCats || []).forEach(function (c) { if (list.indexOf(c) < 0) list.push(c); });
  return list;
}

export function renderCats() {
  const cur = state.cur;
  const box = $("#cats");
  if (!box || !cur) return;
  const c = catOf(cur);
  const list = catList();
  const custom = list.indexOf(c) < 0;
  box.innerHTML = list.map(function (x) {
    return '<button class="chip" type="button" data-cat="' + esc(x) + '" aria-pressed="' + (x === c) + '">' + esc(x) + "</button>";
  }).join("") + '<button class="chip ghost" type="button" data-cat="" aria-pressed="' + custom + '">' + (custom ? esc(c) : "自定义…") + "</button>";
  $("#cat-custom-wrap").hidden = !custom;
  if (custom && document.activeElement !== $("#cat-custom")) $("#cat-custom").value = c;
}

function recentTags() {
  const out = [];
  allDrafts().forEach(function (d) {
    if (state.cur && d.id !== state.cur.id) {
      d.tags.forEach(function (t) { if (out.indexOf(t) < 0) out.push(t); });
    }
  });
  return out;
}

function renderTags() {
  const cur = state.cur;
  const box = $("#tag-box");
  const input = $("#tag-in");
  if (!box || !input || !cur) return;
  $$(".chip", box).forEach(function (c) { c.remove(); });
  cur.tags.forEach(function (t, k) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chip tag";
    b.dataset.k = k;
    b.setAttribute("aria-label", "移除标签 " + t);
    b.innerHTML = "#" + esc(t) + '<span class="x" aria-hidden="true">×</span>';
    box.insertBefore(b, input);
  });
  const used = {};
  cur.tags.forEach(function (t) { used[t.toLowerCase()] = 1; });
  const seen = {};
  const sugs = recentTags().concat(TAGS).filter(function (t) {
    const k = t.toLowerCase();
    if (used[k] || seen[k]) return false;
    seen[k] = 1;
    return true;
  }).slice(0, 10);
  $("#tag-sugs").innerHTML = sugs.map(function (t) {
    return '<button class="chip ghost" type="button" data-t="' + esc(t) + '">+ ' + esc(t) + "</button>";
  }).join("");
}

function addTags(raw) {
  const cur = state.cur;
  if (!cur) return;
  let added = false;
  raw.split(/[,，、\n]/).forEach(function (t) {
    t = t.trim().replace(/^#/, "");
    if (t && !cur.tags.some(function (x) { return x.toLowerCase() === t.toLowerCase(); })) {
      cur.tags.push(t);
      added = true;
    }
  });
  if (added) { renderTags(); touch(); }
}

function renderFeature() {
  const cur = state.cur;
  if (!cur) return;
  $$("#feature-seg button").forEach(function (b) { b.setAttribute("aria-pressed", String(b.dataset.v === cur.featureMode)); });
  $("#f-fpath").hidden = cur.featureMode !== "path";
}

function renderViewSeg() {
  const cur = state.cur;
  if (!cur) return;
  const v = cur.view || "";
  $$("#view-seg button").forEach(function (b) {
    b.setAttribute("aria-pressed", String((b.dataset.v || "") === v));
  });
}

function moreCount() {
  const cur = state.cur;
  if (!cur) return 0;
  return [cur.previewImage.trim(), cur.featureMode !== "off", cur.pin, cur.highlight, cur.hidden,
    String(cur.order).trim(), String(cur.chapters).trim(), cur.extra.trim()].filter(Boolean).length;
}

export function fillFields() {
  const cur = state.cur;
  if (!cur) return;
  $$("[data-f]").forEach(function (el) {
    const k = el.dataset.f;
    if (el.type === "checkbox") el.checked = !!cur[k];
    else if (el.value !== String(cur[k] == null ? "" : cur[k])) el.value = cur[k] == null ? "" : cur[k];
  });
  renderCats();
  renderTags();
  renderFeature();
  renderViewSeg();
  $("#more").open = moreCount() > 0;
  updateDerived();
  syncStageUi();
}

export function scheduleDerived() {
  if (_derivedRaf) return;
  _derivedRaf = requestAnimationFrame(function () { _derivedRaf = 0; updateDerived(); });
}

export function updateDerived() {
  const cur = state.cur;
  if (!cur) return;
  const slug = slugOf(cur);
  const cat = catOf(cur);
  $("#doc-path").innerHTML = '<span class="p">posts/' + esc(cat) + "/<b>" + esc(slug) + "</b>.md</span>" +
    (srcOf(cur) ? '<span class="badge ink" title="从 pilog 载入，发布为修改">线上</span>' : "") +
    (cur.draft ? '<span class="badge">DRAFT</span>' : "");
  $("#slug-hint").innerHTML = cur.slug ? "网址：<code>posts/" + esc(cat) + "/" + esc(slug) + ".html</code>"
    : "未填写时使用 <code>" + esc(slug) + "</code>。仅英文、数字和连字符最稳妥。";
  const mc = moreCount();
  $("#more-n").textContent = mc ? "已设置 " + mc + " 项" : "封面 · 置顶 · 高亮 · 隐藏 · 排序";
  const pl = cur.preview.trim().length;
  $("#preview-n").textContent = pl ? pl + " 字" : "留空则自动截取正文";
  const appEl = $("#app");
  if (appEl && appEl.dataset.view === "meta") {
    $("#fm-path").textContent = pathOf(cur);
    $("#fm-pre").textContent = "---\n" + fmLines(cur).join("\n") + "\n---";
  }
  if (appEl && appEl.dataset.view === "preview") renderPreview();
  if ($("#sheet-export").classList.contains("is-open")) renderExport();
}

function metaHtml(d) {
  const words = proseCount(d.body);
  return "<span>" + esc(d.date || today()) + "</span><span>" + words + " 字 · 约 " + Math.max(1, Math.ceil(words / 450)) + " 分钟</span>" +
    d.tags.map(function (t) { return '<span class="tag">#' + esc(t) + "</span>"; }).join("") +
    '<span class="folder">⊞ posts/' + esc(catOf(d)) + "</span>";
}

export function renderPreview() {
  const out = $("#pv-out");
  const sitePane = $("#pv-site");
  const pvView = $("#view-preview");
  const d = state.cur;
  if (!out || !d) return;
  const words = proseCount(d.body);
  const isSite = state.prefs.pv === "site";
  if (pvView) pvView.classList.toggle("is-site", isSite);
  out.hidden = isSite;
  if (sitePane) sitePane.hidden = !isSite;
  if (isSite) {
    $("#pv-stat").textContent = "";
    refreshSitePreview();
    return;
  }
  const title = d.title.trim() || firstHeading(d.body) || slugOf(d);
  $("#pv-stat").textContent = words + " 字 · " + d.body.split("\n").length + " 行";
  if (state.prefs.pv === "card") {
    const pre = d.preview.trim() || autoPreview(d.body);
    const img = d.previewImage.trim() || (d.featureMode === "path" ? d.featurePath.trim() : "");
    const imgSrc = img ? assetUrl(img) : "";
    out.innerHTML = '<div class="post"><div class="card' + (d.highlight ? " is-hl" : "") + '"><div class="card-body">' +
      '<div class="card-meta"><span>' + esc(d.date || today()) + "</span>" + (d.pin ? '<span class="badge ink">置顶</span>' : "") +
      (d.draft ? '<span class="badge">DRAFT</span>' : "") + (d.hidden ? '<span class="badge">隐藏</span>' : "") +
      '<span class="folder">posts/' + esc(catOf(d)) + "</span></div>" +
      "<h3>" + esc(title) + "</h3>" +
      '<div class="card-pre">' + (pre ? inline(pre, null) : '<span style="color:var(--mute)">（没有可截取的正文）</span>') + "</div>" +
      (d.tags.length ? '<div class="card-tags">' + d.tags.map(function (t) { return "<span>#" + esc(t) + "</span>"; }).join("") + "</div>" : "") +
      '</div><div class="card-img">' + (img ? (imgSrc ? '<img src="' + imgSrc + '" alt="">' : "IMG<br>" + esc(img)) : "NO IMAGE") + "</div></div>" +
      '<p class="card-note">首页卡片的近似效果。' + (d.preview.trim() ? "使用你填写的预览文本。" : "未填预览文本，按 pilog 的规则从正文截取。") +
      (d.featureMode !== "off" ? "开启 feature 后线上会整卡显示封面。" : "") + "</p></div>";
    return;
  }
  const mdHtml = d.body.trim() ? renderMarkdown(d.body)
    : '<div class="empty-state">正文还是空的<br>去「写作」写点什么吧</div>';
  const ev = effectiveView(d);
  const postCls = "post" + (ev === "book" ? " is-book" : ev === "compare" ? " is-compare" : "");
  out.innerHTML = '<article class="' + postCls + '"><div class="post-crumb"><span>posts / ' + esc(catOf(d)).replace(/\//g, " / ") +
    "</span>" + (d.draft ? '<span class="badge">DRAFT · 不进入构建</span>' : "") +
    (d.hidden ? '<span class="badge">HIDDEN</span>' : "") + (d.highlight ? '<span class="badge hl">高亮</span>' : "") + "</div>" +
    '<h1 class="post-title' + (d.title.trim() ? "" : " is-empty") + '">' + esc(title) + "</h1>" +
    '<div class="post-meta">' + metaHtml(d) + '</div><div class="md">' + mdHtml + "</div></article>";
  renderMathIn(out);
  $$("img[data-src]", out).forEach(function (im) {
    im.addEventListener("error", function () {
      const span = document.createElement("span");
      span.innerHTML = imgPh(esc(im.alt), esc(im.dataset.src));
      im.replaceWith(span.firstChild);
    }, { once: true });
  });
}

export function syncPvSeg() {
  $$("#pv-seg button").forEach(function (b) { b.setAttribute("aria-pressed", String(b.dataset.v === state.prefs.pv)); });
}

export function setView(v) {
  const appEl = $("#app");
  if (!appEl || appEl.dataset.view === v) return;
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  appEl.dataset.view = v;
  $$(".tab").forEach(function (t) { t.setAttribute("aria-selected", String(t.dataset.view === v)); });
  state.prefs.view = v;
  store.set("prefs", state.prefs);
  updateDerived();
}

/* ================= editor operations ================= */
function lineStart(v, pos) { return v.lastIndexOf("\n", pos - 1) + 1; }
function lineEnd(v, pos) { const e = v.indexOf("\n", pos); return e < 0 ? v.length : e; }

export function replaceRange(a, b, text, selA, selB) {
  const body = state.body;
  if (!body) return;
  body.focus();
  body.setSelectionRange(a, b);
  let ok = false;
  try { ok = document.execCommand("insertText", false, text); } catch (e) { ok = false; }
  if (!ok || body.value.slice(a, a + text.length) !== text) {
    body.setRangeText(text, a, b, "end");
    body.dispatchEvent(new Event("input", { bubbles: true }));
  }
  if (selA != null) body.setSelectionRange(selA, selB == null ? selA : selB);
}

function syncBodyCaret() {
  const body = state.body;
  if (!body || document.activeElement !== body) return;
  const a = body.selectionStart;
  const b = body.selectionEnd;
  try { body.setSelectionRange(a, b); } catch (e) { /* ignore */ }
}

function queueBodyCaretSync() {
  clearTimeout(_bodyCaretTimer);
  _bodyCaretTimer = setTimeout(syncBodyCaret, 0);
}

function repairAppendedInput(snapshot, data) {
  const body = state.body;
  if (!body || !snapshot || !_edCoarse.matches || !snapshot.value || !data) return false;
  const actual = body.value;
  const suffix = actual.slice(snapshot.value.length);
  if (actual !== snapshot.value + suffix || suffix !== data) return false;
  const expected = snapshot.value.slice(0, snapshot.a) + data + snapshot.value.slice(snapshot.b);
  if (actual === expected) return false;
  const caret = snapshot.a + data.length;
  body.value = expected;
  body.setSelectionRange(caret, caret);
  _fixingBodyInput = true;
  try {
    let fixed;
    try {
      fixed = new InputEvent("input", { bubbles: true, inputType: "insertText", data: data });
    } catch (e) {
      fixed = new Event("input", { bubbles: true });
    }
    body.dispatchEvent(fixed);
  } finally {
    _fixingBodyInput = false;
  }
  return true;
}

function wrap(before, after, placeholder) {
  const body = state.body;
  if (!body) return;
  const a = body.selectionStart;
  const b = body.selectionEnd;
  const v = body.value;
  const sel = v.slice(a, b);
  if (sel && v.slice(a - before.length, a) === before && v.slice(b, b + after.length) === after) {
    replaceRange(a - before.length, b + after.length, sel, a - before.length, b - before.length);
    return;
  }
  const inner = sel || placeholder;
  replaceRange(a, b, before + inner + after, a + before.length, a + before.length + inner.length);
}

function mapLines(fn) {
  const body = state.body;
  if (!body) return;
  const v = body.value;
  const a = lineStart(v, body.selectionStart);
  const b = lineEnd(v, body.selectionEnd);
  const src = v.slice(a, b).split("\n");
  const next = fn(src).join("\n");
  replaceRange(a, b, next, a, a + next.length);
  if (src.length === 1) body.setSelectionRange(a + next.length, a + next.length);
}

const LIST_PREFIX = /^(\s*)([-*+] \[[ xX]\] |[-*+] |\d+[.)] |> ?)?/;
function togglePrefix(kind) {
  mapLines(function (ls) {
    const all = ls.every(function (l) {
      const m = l.match(LIST_PREFIX)[2] || "";
      return kind === "task" ? /\[[ xX]\]/.test(m)
        : kind === "ul" ? /^[-*+] (?!\[)/.test(m)
        : kind === "ol" ? /^\d/.test(m)
        : /^>/.test(m);
    });
    let num = 0;
    return ls.map(function (l) {
      const m = l.match(LIST_PREFIX);
      const ind = m[1];
      const rest = l.slice(m[0].length);
      if (all) return ind + rest;
      num++;
      const p = kind === "task" ? "- [ ] " : kind === "ul" ? "- " : kind === "ol" ? num + ". " : "> ";
      return ind + p + rest;
    });
  });
}

function cycleHeading() {
  mapLines(function (ls) {
    return ls.map(function (l) {
      const m = l.match(/^(#{1,6}) /);
      const lv = m ? m[1].length : 0;
      const rest = m ? l.slice(m[0].length) : l;
      const next = lv === 0 ? 2 : lv === 2 ? 3 : lv === 3 ? 4 : 0;
      return (next ? "#".repeat(next) + " " : "") + rest;
    });
  });
}

function ensureBlock(text, selOffset, selLen) {
  const body = state.body;
  if (!body) return;
  const a = body.selectionStart;
  const b = body.selectionEnd;
  const v = body.value;
  const pre = a === 0 || v[a - 1] === "\n" ? (a > 1 && v[a - 2] !== "\n" ? "\n" : "") : "\n\n";
  const post = v[b] === "\n" || b === v.length ? "" : "\n";
  const at = a + pre.length + selOffset;
  replaceRange(a, b, pre + text + post, at, at + (selLen || 0));
}

function inFence(v, pos) {
  let n = 0;
  const re = /^ {0,3}(```|~~~)/gm;
  const head = v.slice(0, pos);
  while (re.exec(head)) n++;
  return n % 2 === 1;
}

export function syncPointer() {
  const appEl = $("#app");
  if (appEl) appEl.classList.toggle("is-fine", !_edCoarse.matches);
}

function syncKb() {
  const appEl = $("#app");
  const vv = window.visualViewport;
  const a = document.activeElement;
  const editing = !!a && (a.tagName === "TEXTAREA" || (a.tagName === "INPUT" && /^(text|search|number|)$/.test(a.type)));
  const h = vv ? vv.height : window.innerHeight;
  const kb = _edCoarse.matches && editing && (!vv || h < _maxH * 0.8);
  if (appEl) {
    appEl.classList.toggle("is-kb", kb);
    appEl.classList.toggle("is-typing", _edCoarse.matches && a === state.body && kb);
  }
}

export function fit() {
  const vv = window.visualViewport;
  const h = vv ? vv.height : window.innerHeight;
  const viewportChanged = _vvFitH && Math.abs(h - _vvFitH) > 40;
  _vvFitH = h;
  if (h > _maxH || Math.abs(window.innerWidth - _vvFitW) > 40) {
    _maxH = h;
    _vvFitW = window.innerWidth;
  }
  document.documentElement.style.setProperty("--app-h", Math.round(h) + "px");
  const appEl = $("#app");
  if (appEl) appEl.style.top = vv ? Math.max(0, vv.offsetTop) + "px" : "0";
  syncKb();
  if (viewportChanged && document.activeElement === state.body) {
    syncBodyCaret();
    setTimeout(function () {
      syncBodyCaret();
      getPlatform().syncEditorInput();
    }, 0);
  }
}

export function syncThemeBtn() {
  const dark = document.documentElement.dataset.theme === "dark";
  const more = $("#more-theme");
  if (more) more.textContent = dark ? "深色" : "浅色";
  const btn = $("#btn-theme");
  if (btn) btn.setAttribute("aria-label", "外观：" + (dark ? "深色" : "浅色"));
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = dark ? "#17181a" : "#f7f7f7";
  syncSitePreviewTheme();
}

function canShareFile() {
  try {
    return !!(navigator.canShare && navigator.canShare({ files: [new File(["x"], "x.md", { type: "text/markdown" })] }));
  } catch (e) { return false; }
}

export function renderExport() {
  const d = state.cur;
  if (!d) return;
  const slug = slugOf(d);
  const cat = catOf(d);
  const text = buildFile(d);
  const full = pathOf(d);
  const cut = full.lastIndexOf("/") + 1;
  $("#ex-path").innerHTML = esc(full.slice(0, cut)) + "<b>" + esc(full.slice(cut)) + "</b>";
  const bytes = new Blob([text]).size;
  $("#ex-stat").innerHTML = "<span>" + proseCount(d.body) + " 字</span><span>" +
    (bytes > 2048 ? (bytes / 1024).toFixed(1) + " KB" : bytes + " B") + "</span><span>" +
    (d.tags.length ? d.tags.map(function (t) { return "#" + esc(t); }).join(" ") : "无标签") + "</span>";
  $("#ex-dir").textContent = "blogs/posts/" + cat + "/";
  const notes = [];
  if (!d.title.trim()) {
    const h = firstHeading(d.body);
    notes.push(h ? "未填标题：博客会使用正文第一个标题「" + esc(h) + "」。" : "未填标题：博客会用文件名 <code>" + esc(slug) + "</code> 当标题。");
  }
  if (!d.slug.trim()) notes.push("未填文件名：将使用 <code>" + esc(slug) + ".md</code>，可在「信息」里修改。");
  if (!d.body.trim()) notes.push("正文是空的。");
  if (d.draft) notes.push("已勾选草稿：这篇放进仓库后不会进入构建。");
  if (d.hidden) notes.push("已勾选隐藏：不会生成页面。");
  $("#ex-notes").innerHTML = notes.length
    ? notes.map(function (n) { return '<p class="note">' + n + "</p>"; }).join("")
    : d.exported ? '<p class="note ok">上次导出于 ' + relTime(d.exported) + "，之后" + (d.updated > d.exported ? "有改动。" : "没有改动。") + "</p>" : "";

  const pics = assetsForDraft(d);
  if (!pics.length) $("#ex-images").innerHTML = "";
  else {
    $("#ex-images").innerHTML = '<div class="sub">图片</div><div class="ex-imgs">' + pics.map(function (r) {
      return '<div class="ex-img"><img src="' + assetThumb(r.name) + '" alt=""><span>' + esc(r.name) + "<br>" +
        r.w + "×" + r.h + " · " + sizeLabel(r.bytes) + '</span><button type="button" data-img-dl="' + esc(r.name) + '">下载</button></div>';
    }).join("") + '</div><p class="hint">发布 PR 时会自动上传到 <code>blogs/assets/</code>；手动发布请先逐张下载，和 .md 一起提交。</p>';
  }
  const share = canShareFile();
  $("#btn-share").hidden = !share;
  $("#btn-share").parentNode.classList.toggle("one", !share);
  renderExportConnectors();
}

export function markExported() {
  if (!state.cur) return;
  state.cur.exported = Date.now();
  state.dirty = true;
  saveNow();
  renderExport();
}

export function showSheet(name) {
  const el = $("#sheet-" + name);
  if (!el) return;
  if (_openSheet && _openSheet !== el) _openSheet.classList.remove("is-open");
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  saveNow();
  if (name === "export") renderExport();
  if (name === "connectors") {
    $("#tok-msg").innerHTML = "";
    renderConnectorsSheet();
  }
  if (name === "publish") {
    $("#pub-out").innerHTML = "";
    $("#pub-steps").hidden = true;
    preparePublishReview({ forceRefresh: false });
  }
  if (name === "remote") prepareRemoteSheet();
  if (name === "drafts") {
    setMenu(false);
    resetSearch();
    renderDrafts();
  }
  if (name === "more") renderMoreSummary();
  el.classList.add("is-open");
  $("#scrim").classList.add("is-on");
  if (!_openSheet) history.pushState({ sheet: name }, "");
  _openSheet = el;
  setTimeout(function () { const x = $(".x", el); if (x && !_edCoarse.matches) x.focus(); }, 60);
}

export function hideSheet(fromPop) {
  if (!_openSheet) return;
  _openSheet.style.transform = "";
  _openSheet.style.transition = "";
  _openSheet.classList.remove("is-open");
  $("#scrim").classList.remove("is-on");
  _openSheet = null;
  if (!fromPop && history.state && history.state.sheet) history.back();
}

export function bindEditor() {
  const body = state.body;
  const appEl = state.app;
  const fields = $$("[data-f]");

  fields.forEach(function (el) {
    el.addEventListener(el.type === "checkbox" ? "change" : "input", function () {
      const k = el.dataset.f;
      if (!state.cur) return;
      state.cur[k] = el.type === "checkbox" ? el.checked : el.value;
      if (k === "time") state.cur.sec = "";
      if (k === "title") fields.forEach(function (o) { if (o !== el && o.dataset.f === "title") o.value = el.value; });
      if (k === "blogPublish") syncStageUi();
      touch();
    });
  });

  $("#btn-stage-blog").addEventListener("click", function () {
    if (!state.cur) return;
    const next = !state.cur.blogPublish;
    setDraftBlogPublish(state.cur, next);
    toast(next ? "已加入待发清单" : "已移出待发清单");
  });

  $("#f-slug").addEventListener("blur", function () {
    if (!state.cur) return;
    const v = cleanSlug(this.value);
    if (v !== state.cur.slug) { state.cur.slug = v; this.value = v; touch(); }
  });
  $("#f-slug").placeholder = "默认使用日期和六位编号";
  $("#btn-slug").addEventListener("click", function () {
    if (!state.cur) return;
    state.cur.slug = autoSlug(state.cur);
    $("#f-slug").value = state.cur.slug;
    touch();
    toast("文件名：" + state.cur.slug + ".md");
  });
  $("#btn-now").addEventListener("click", function () {
    if (!state.cur) return;
    state.cur.date = today();
    state.cur.time = nowHM();
    state.cur.sec = pad(new Date().getSeconds());
    $("#f-date").value = state.cur.date;
    $("#f-time").value = state.cur.time;
    touch();
  });
  $("#f-title").addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.isComposing && body) { e.preventDefault(); body.focus(); }
  });

  $("#cats").addEventListener("click", function (e) {
    const b = e.target.closest("[data-cat]");
    if (!b || !state.cur) return;
    if (b.dataset.cat) {
      state.cur.category = b.dataset.cat;
      state.prefs.cat = state.cur.category;
      store.set("prefs", state.prefs);
      renderCats();
      touch();
    } else {
      $("#cat-custom-wrap").hidden = false;
      $("#cat-custom").focus();
    }
  });
  $("#cat-custom").addEventListener("input", function () {
    if (!state.cur) return;
    const v = cleanCat(this.value);
    if (!v) return;
    state.cur.category = v;
    state.prefs.cat = v;
    store.set("prefs", state.prefs);
    touch();
    $$("#cats .chip").forEach(function (b) {
      b.setAttribute("aria-pressed", String(b.dataset.cat === v || (!b.dataset.cat && catList().indexOf(v) < 0)));
    });
  });
  $("#cat-custom").addEventListener("change", renderCats);

  $("#tag-in").addEventListener("keydown", function (e) {
    if (e.isComposing || !state.cur) return;
    if (e.key === "Enter") { e.preventDefault(); addTags(this.value); this.value = ""; }
    else if (e.key === "Backspace" && !this.value && state.cur.tags.length) {
      state.cur.tags.pop();
      renderTags();
      touch();
    }
  });
  $("#tag-in").addEventListener("input", function () {
    if (/[,，、]/.test(this.value)) { addTags(this.value); this.value = ""; }
  });
  $("#tag-in").addEventListener("blur", function () { if (this.value.trim()) { addTags(this.value); this.value = ""; } });
  $("#tag-box").addEventListener("click", function (e) {
    const b = e.target.closest(".chip.tag");
    if (b && state.cur) { state.cur.tags.splice(+b.dataset.k, 1); renderTags(); touch(); }
    else if (e.target === this) $("#tag-in").focus();
  });
  $("#tag-sugs").addEventListener("click", function (e) {
    const b = e.target.closest("[data-t]");
    if (b) addTags(b.dataset.t);
  });

  $("#feature-seg").addEventListener("click", function (e) {
    const b = e.target.closest("button");
    if (!b || !state.cur) return;
    state.cur.featureMode = b.dataset.v;
    renderFeature();
    touch();
    if (state.cur.featureMode === "path") $("#f-fpath").focus();
  });
  $("#view-seg").addEventListener("click", function (e) {
    const b = e.target.closest("button");
    if (!b || !state.cur) return;
    state.cur.view = (b.dataset.v === "auto" || !b.dataset.v) ? "" : b.dataset.v;
    renderViewSeg();
    touch();
  });

  $("#pv-out").addEventListener("click", function (e) {
    const a = e.target.closest("a");
    if (!a) return;
    const href = a.getAttribute("href") || "";
    if (a.classList.contains("wikilink")) { e.preventDefault(); toast("站内引用：发布后会链接到对应文章"); return; }
    if (href[0] === "#") {
      e.preventDefault();
      const t = document.getElementById(decodeURIComponent(href.slice(1)));
      if (t) t.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    if (!/^https?:/i.test(href)) { e.preventDefault(); toast("相对链接在预览里不跳转"); }
  });
  $("#pv-seg").addEventListener("click", function (e) {
    const b = e.target.closest("button");
    if (!b) return;
    state.prefs.pv = b.dataset.v;
    store.set("prefs", state.prefs);
    syncPvSeg();
    renderPreview();
    $("#view-preview").scrollTop = 0;
  });

  $$(".tab").forEach(function (t) { t.addEventListener("click", function () { setView(t.dataset.view); }); });
  $("#doc-path").addEventListener("click", function () { setView("meta"); });

  if (body) {
    body.addEventListener("focus", queueBodyCaretSync);
    body.addEventListener("pointerup", queueBodyCaretSync);
    body.addEventListener("beforeinput", function (e) {
      if (!_edCoarse.matches || e.isComposing || typeof e.data !== "string" || !e.data ||
        (e.inputType !== "insertText" && e.inputType !== "insertReplacementText")) return;
      _bodyInputSnapshot = { value: body.value, a: body.selectionStart, b: body.selectionEnd };
    });
    body.addEventListener("input", function (e) {
      if (_fixingBodyInput || !_bodyInputSnapshot || e.isComposing) return;
      const snapshot = _bodyInputSnapshot;
      _bodyInputSnapshot = null;
      repairAppendedInput(snapshot, typeof e.data === "string" ? e.data : "");
    });
    body.addEventListener("compositionstart", function () {
      if (!_edCoarse.matches) return;
      _bodyCompositionSnapshot = { value: body.value, a: body.selectionStart, b: body.selectionEnd };
    });
    body.addEventListener("compositionend", function (e) {
      const snapshot = _bodyCompositionSnapshot;
      _bodyCompositionSnapshot = null;
      repairAppendedInput(snapshot, e.data || "");
    });
    body.addEventListener("beforeinput", function (e) {
      if (e.inputType !== "insertLineBreak" && e.inputType !== "insertParagraph") return;
      if (e.isComposing || body.selectionStart !== body.selectionEnd) return;
      const v = body.value;
      const pos = body.selectionStart;
      const ls = lineStart(v, pos);
      const line = v.slice(ls, pos);
      if (inFence(v, ls)) return;
      const m = line.match(/^(\s*)([-*+] \[[ xX]\] |[-*+] |(\d+)([.)]) |> ?)/);
      if (!m) return;
      e.preventDefault();
      if (!line.slice(m[0].length).trim() && lineEnd(v, pos) === pos) {
        replaceRange(ls, pos, "", ls);
        return;
      }
      const next = m[3] ? (parseInt(m[3], 10) + 1) + m[4] + " " : /\[[ xX]\]/.test(m[2]) ? m[2].replace(/\[[xX]\]/, "[ ]") : m[2];
      replaceRange(pos, pos, "\n" + m[1] + next, pos + 1 + m[1].length + next.length);
    });
    body.addEventListener("keydown", function (e) {
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k === "b" || k === "i") { e.preventDefault(); KEYS[k](); }
    });
  }

  const KEYS = {
    undo: function () { if (body) { body.focus(); document.execCommand("undo"); } },
    redo: function () { if (body) { body.focus(); document.execCommand("redo"); } },
    h: cycleHeading,
    b: function () { wrap("**", "**", "加粗"); },
    i: function () { wrap("*", "*", "斜体"); },
    s: function () { wrap("~~", "~~", "删除"); },
    code: function () { wrap("`", "`", "code"); },
    math: function () { wrap("$", "$", "x"); },
    mathblock: function () {
      const sel = body ? body.value.slice(body.selectionStart, body.selectionEnd) : "";
      ensureBlock("$$\n" + sel + "\n$$", 3, sel.length);
    },
    ul: function () { togglePrefix("ul"); },
    ol: function () { togglePrefix("ol"); },
    task: function () { togglePrefix("task"); },
    quote: function () { togglePrefix("quote"); },
    fence: function () {
      const sel = body ? body.value.slice(body.selectionStart, body.selectionEnd) : "";
      ensureBlock("```\n" + (sel || "") + "\n```", 3, 0);
    },
    link: function () {
      if (!body) return;
      const a = body.selectionStart;
      const b = body.selectionEnd;
      const sel = body.value.slice(a, b);
      if (/^https?:\/\//.test(sel)) replaceRange(a, b, "[文字](" + sel + ")", a + 1, a + 3);
      else if (sel) replaceRange(a, b, "[" + sel + "](https://)", a + sel.length + 3, a + sel.length + 11);
      else replaceRange(a, b, "[文字](https://)", a + 1, a + 3);
    },
    wiki: function () { wrap("[[", "]]", "文章标题"); },
    hr: function () { ensureBlock("---\n", 4, 0); },
    indent: function () { mapLines(function (ls) { return ls.map(function (l) { return "    " + l; }); }); },
    outdent: function () { mapLines(function (ls) { return ls.map(function (l) { return l.replace(/^ {1,4}/, ""); }); }); },
  };
  $("#fmt-keys").addEventListener("pointerdown", function (e) { if (e.target.closest(".fk")) e.preventDefault(); });
  $("#fmt-keys").addEventListener("click", function (e) {
    const k = e.target.closest(".fk");
    if (k && KEYS[k.dataset.k]) KEYS[k.dataset.k]();
  });
  $("#btn-fmt-img").addEventListener("pointerdown", function (e) { e.preventDefault(); });
  $("#btn-fmt-img").addEventListener("click", function () { openImages(); });
  $("#btn-done").addEventListener("pointerdown", function (e) { e.preventDefault(); });
  $("#btn-done").addEventListener("click", function () { if (body) body.blur(); saveNow(); });

  const vv = window.visualViewport;
  if (vv) { vv.addEventListener("resize", fit); vv.addEventListener("scroll", fit); }
  window.addEventListener("resize", fit);
  document.addEventListener("focusin", function () { setTimeout(function () { syncKb(); syncBodyCaret(); }, 60); });
  document.addEventListener("focusout", function () { setTimeout(syncKb, 60); });
  if (_edCoarse.addEventListener) _edCoarse.addEventListener("change", function () { syncPointer(); syncKb(); });

  /* gestures */
  let swipe = null;
  let dragEl = null;
  function dragReset() {
    if (dragEl) { dragEl.style.transition = ""; dragEl.style.transform = ""; dragEl = null; }
  }
  function swipeBlocked(t) {
    if (!t || !t.closest) return true;
    if (appEl && appEl.classList.contains("is-kb")) return true;
    if (t.closest(".sheet, .scrim, .dock, .fmt, .affix, .pv-site")) return true;
    if (t.closest("input, select, a, button")) return true;
    if (t.closest("textarea")) return t !== body;
    if (t.closest(".pk, .tbl, .fmt-scroll, pre, table, .diff-table-wrap")) return true;
    return false;
  }
  function viewSlide(dir) {
    if (!appEl) return false;
    const i = VIEW_ORDER.indexOf(appEl.dataset.view);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= VIEW_ORDER.length) return false;
    setView(VIEW_ORDER[j]);
    const el = $("#view-" + VIEW_ORDER[j]);
    if (el) {
      el.classList.remove("is-slide-l", "is-slide-r");
      void el.offsetWidth;
      el.classList.add(dir > 0 ? "is-slide-l" : "is-slide-r");
      setTimeout(function () { el.classList.remove("is-slide-l", "is-slide-r"); }, 240);
    }
    return true;
  }
  $(".views").addEventListener("touchstart", function (e) {
    swipe = null;
    dragReset();
    if (e.touches.length !== 1 || swipeBlocked(e.target)) return;
    const t = e.touches[0];
    swipe = { x: t.clientX, y: t.clientY, at: Date.now(), horiz: false, dead: false };
  }, { passive: true });
  $(".views").addEventListener("touchmove", function (e) {
    if (!swipe || swipe.dead) return;
    if (e.touches.length !== 1) { swipe = null; dragReset(); return; }
    const t = e.touches[0];
    const dx = t.clientX - swipe.x;
    const dy = t.clientY - swipe.y;
    if (!swipe.horiz && Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { swipe.dead = true; return; }
    if (!swipe.horiz && Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      swipe.horiz = true;
      dragEl = $("#view-" + appEl.dataset.view);
    }
    if (!swipe.horiz) return;
    if (e.cancelable) e.preventDefault();
    if (dragEl) {
      const i = VIEW_ORDER.indexOf(appEl.dataset.view);
      const edge = (i === 0 && dx > 0) || (i === VIEW_ORDER.length - 1 && dx < 0);
      dragEl.style.transition = "none";
      dragEl.style.transform = "translateX(" + Math.round(dx * (edge ? 0.16 : 0.32)) + "px)";
    }
  }, { passive: false });
  $(".views").addEventListener("touchend", function (e) {
    const s = swipe;
    swipe = null;
    let dx = 0;
    let dy = 0;
    let dt = 0;
    if (s && e.changedTouches && e.changedTouches[0]) {
      dx = e.changedTouches[0].clientX - s.x;
      dy = e.changedTouches[0].clientY - s.y;
      dt = Date.now() - s.at;
    }
    const el = dragEl;
    dragEl = null;
    if (el) {
      el.style.transition = "transform .16s steps(3, end)";
      el.style.transform = "";
      setTimeout(function () { el.style.transition = ""; }, 200);
    }
    if (!s || s.dead || !s.horiz) return;
    if (dt > 800 || Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
    viewSlide(dx < 0 ? 1 : -1);
  });
  $(".views").addEventListener("touchcancel", function () { swipe = null; dragReset(); });

  $$(".sheet-h").forEach(function (h) {
    let st = null;
    h.addEventListener("touchstart", function (e) {
      if (e.touches.length !== 1 || !_openSheet) return;
      st = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      _openSheet.style.transition = "none";
    }, { passive: true });
    h.addEventListener("touchmove", function (e) {
      if (!st || !_openSheet) return;
      const dy = e.touches[0].clientY - st.y;
      const dx = e.touches[0].clientX - st.x;
      if (dy > 6 && dy > Math.abs(dx)) {
        if (e.cancelable) e.preventDefault();
        _openSheet.style.transform = "translateY(" + Math.round(dy) + "px)";
      }
    }, { passive: false });
    function sheetSwipeEnd(e) {
      if (!st || !_openSheet) { st = null; return; }
      const dy = e.changedTouches && e.changedTouches[0] ? e.changedTouches[0].clientY - st.y : 0;
      _openSheet.style.transition = "";
      _openSheet.style.transform = "";
      st = null;
      if (dy > 90) hideSheet(false);
    }
    h.addEventListener("touchend", sheetSwipeEnd);
    h.addEventListener("touchcancel", sheetSwipeEnd);
  });

  /* sheets & navigation */
  window.addEventListener("popstate", function () { hideSheet(true); });
  $$("[data-open]").forEach(function (b) { b.addEventListener("click", function () { showSheet(b.dataset.open); }); });
  $("#btn-drafts").addEventListener("click", function () { showSheet("drafts"); });
  $$("[data-close]").forEach(function (b) { b.addEventListener("click", function () { hideSheet(false); }); });
  $("#scrim").addEventListener("click", function () { hideSheet(false); });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && _openSheet) hideSheet(false);
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s" && state.cur) {
      e.preventDefault();
      state.dirty = true;
      saveNow();
      toast("已保存到本机 " + clock(state.cur.updated));
    }
  });

  /* local export actions */
  $("#btn-download").addEventListener("click", function () {
    if (!state.cur) return;
    const fname = slugOf(state.cur) + ".md";
    const blob = new Blob([buildFile(state.cur)], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fname;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    markExported();
    toast("已下载 " + fname);
  });
  $("#btn-share").addEventListener("click", function () {
    if (!state.cur) return;
    const fname = slugOf(state.cur) + ".md";
    const file = new File([buildFile(state.cur)], fname, { type: "text/markdown" });
    navigator.share({ files: [file], title: state.cur.title || fname }).then(markExported).catch(function (e) {
      if (e && e.name !== "AbortError") toast("分享失败：" + e.message);
    });
  });
  $("#btn-copy-all").addEventListener("click", function () {
    if (!state.cur) return;
    copyText(buildFile(state.cur), "已复制完整 Markdown");
    markExported();
  });
  $("#btn-copy-fm").addEventListener("click", function () {
    if (!state.cur) return;
    copyText("---\n" + fmLines(state.cur).join("\n") + "\n---\n", "已复制 front matter");
  });

  /* theme */
  $("#btn-theme").addEventListener("click", function () {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("pilog.theme", next); } catch (e) { /* ignore */ }
    syncThemeBtn();
  });
}

export function isCoarsePointer() {
  return !!_edCoarse.matches;
}
