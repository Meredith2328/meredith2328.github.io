import { SORTS } from "./constants.js";
import { $, $$, esc, relTime, toast } from "./utils.js";
import { catOf, parseFile, blankDraft } from "./frontmatter.js";
import { firstHeading, proseCount } from "./markdown.js";
import {
  store, state, isBlank, loadDraft, allDrafts, writeIndex, persistDraft, removeDraft, saveNow, setSave,
} from "./store.js";

let _suppressClick = false;
let _drag = null;
let _menuOpen = false;
let _searchQ = "";
let _searchFull = false;

let _dfHooks = {
  fillFields: function () {},
  hideSheet: function () {},
  setView: function () {},
  openImages: function () {},
  renderMoreSummary: function () {},
  syncThemeBtn: function () {},
  syncStageUi: function () {},
};

export function registerDraftHooks(hooks) {
  Object.assign(_dfHooks, hooks || {});
}

const pinyin = (function () {
  function mk(loc) {
    try { return new Intl.Collator(loc, { sensitivity: "base", numeric: true, usage: "sort" }); }
    catch (e) { return null; }
  }
  const c = mk("zh-Hans-CN-u-co-pinyin") || mk("zh-Hans-CN") || mk("zh");
  return c && c.compare("阿", "波") < 0 ? c : null;
})();

export function draftTitle(d) {
  return d.title.trim() || firstHeading(d.body);
}

function pinyinCompare(a, b) {
  return pinyin ? pinyin.compare(a, b) : 0;
}

function cmpTitle(a, b) {
  const ta = draftTitle(a);
  const tb = draftTitle(b);
  if (!ta || !tb) return ta ? -1 : tb ? 1 : 0;
  const r = pinyinCompare(ta, tb);
  return r || (ta === tb ? 0 : ta < tb ? -1 : 1);
}

function cmpUpdated(a, b) { return (b.updated || 0) - (a.updated || 0); }
function cmpCreated(a, b) { return (b.created || 0) - (a.created || 0); }
function rankOf(d) { return d.sortRank == null || !isFinite(d.sortRank) ? -(d.created || 0) : d.sortRank; }
function cmpManual(a, b) { return rankOf(a) - rankOf(b) || cmpUpdated(a, b); }

function sortCmp() {
  return state.prefs.sort === "created" ? cmpCreated
    : state.prefs.sort === "title" ? cmpTitle
    : state.prefs.sort === "manual" ? cmpManual
    : cmpUpdated;
}

function isSticky(d) {
  return !!d.pinned && !d.archived;
}

function draftMatches(d, q) {
  if (!q) return true;
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const hay = _searchFull
    ? (draftTitle(d) + "\n" + d.body + "\n" + (d.tags || []).join(" ") + "\n" + catOf(d)).toLowerCase()
    : draftTitle(d).toLowerCase();
  return terms.every(function (t) { return hay.indexOf(t) >= 0; });
}

function plainPara(p) {
  return p.replace(/^ {0,3}(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/^ {0,3}```.*$/gm, "").replace(/\s+/g, " ").trim();
}

function hlTerms(text, terms) {
  const re = new RegExp(terms.map(function (t) { return t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }).join("|"), "gi");
  let out = "";
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    out += esc(text.slice(last, m.index)) + "<mark>" + esc(m[0]) + "</mark>";
    last = m.index + m[0].length;
    if (m.index === re.lastIndex) re.lastIndex++;
  }
  return out + esc(text.slice(last));
}

function draftSnippet(d, q) {
  if (!_searchFull || !q) return "";
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return "";
  const paras = d.body.replace(/\r\n?/g, "\n").split(/\n{2,}/).map(plainPara).filter(Boolean);
  let best = "";
  let bestScore = 0;
  for (let i = 0; i < paras.length; i++) {
    const low = paras[i].toLowerCase();
    let score = 0;
    for (let k = 0; k < terms.length; k++) if (low.indexOf(terms[k]) >= 0) score++;
    if (score > bestScore) { best = paras[i]; bestScore = score; }
  }
  if (!best) return "";
  const lowBest = best.toLowerCase();
  let at = -1;
  terms.forEach(function (t) {
    const p = lowBest.indexOf(t);
    if (p >= 0 && (at < 0 || p < at)) at = p;
  });
  if (at < 0) at = 0;
  const start = Math.max(0, at - 36);
  const end = Math.min(best.length, at + 120);
  let text = best.slice(start, end).trim();
  if (start > 0) text = "…" + text;
  if (end < best.length) text += "…";
  return '<span class="drow-snip">' + hlTerms(text, terms) + "</span>";
}

export function visibleDrafts() {
  const list = allDrafts().filter(function (d) {
    if (state.prefs.filter === "archived") { if (!d.archived) return false; }
    else if (d.archived) return false;
    return draftMatches(d, _searchQ);
  });
  const cmp = sortCmp();
  return list.sort(function (a, b) {
    if (state.prefs.filter !== "archived" && isSticky(a) !== isSticky(b)) return isSticky(a) ? -1 : 1;
    return cmp(a, b);
  });
}

export function setMenu(open) {
  const pop = $("#d-menu-pop");
  const btn = $("#d-menu");
  if (!pop || !btn) return;
  pop.hidden = !open;
  btn.setAttribute("aria-expanded", String(open));
  _menuOpen = !!open;
}

export function resetSearch() {
  _searchQ = "";
  _searchFull = false;
  const q = $("#d-search");
  const full = $("#d-search-full");
  const clear = $("#d-search-clear");
  if (q) { q.value = ""; q.placeholder = "搜索标题"; }
  if (full) full.setAttribute("aria-pressed", "false");
  if (clear) clear.hidden = true;
}

function syncDraftTools() {
  if (SORTS.indexOf(state.prefs.sort) < 0) state.prefs.sort = "updated";
  if (state.prefs.filter !== "archived") state.prefs.filter = "all";
  $("#d-sort").value = state.prefs.sort;
  const title = $("#sh-drafts-t");
  if (title) title.textContent = state.prefs.filter === "archived" ? "归档" : "稿件";
  const menu = $("#d-menu");
  const back = $("#d-back");
  const isArch = state.prefs.filter === "archived";
  if (menu) menu.hidden = isArch;
  if (back) back.hidden = !isArch;
  if (isArch) setMenu(false);
}

function draftBadges(d, active) {
  return (active ? '<span class="badge ink">编辑中</span>' : "") +
    (d.blogPublish ? '<span class="badge hl">待发布</span>' : "") +
    (d.src ? '<span class="badge">线上</span>' : "") +
    (d.vault && d.vault.sha ? '<span class="badge">已同步</span>' : "") +
    (d.draft ? '<span class="badge">DRAFT</span>' : "") +
    (d.exported && d.exported >= d.updated ? '<span class="badge">已导出</span>' : "") +
    (d.pub && d.pub.number ? '<span class="badge">PR #' + esc(d.pub.number) + "</span>" : "");
}

function draftRow(d) {
  const t = draftTitle(d);
  const active = !!state.cur && state.cur.id === d.id;
  const arch = state.prefs.filter === "archived";
  const btns = arch
    ? '<button class="drow-pin" type="button" data-act="restore" aria-label="恢复到全部稿件">恢复</button>' +
      '<button class="drow-arc is-danger" type="button" data-act="del" aria-label="删除">删除</button>'
    : '<button class="drow-pin' + (d.pinned ? " is-on" : "") + '" type="button" data-act="pin" aria-label="' +
        (d.pinned ? "取消置顶" : "置顶") + '">' + (d.pinned ? "取消置顶" : "置顶") + "</button>" +
      '<button class="drow-arc" type="button" data-act="archive" aria-label="归档">归档</button>';
  return '<div class="drow' + (active ? " is-active" : "") + (d.pinned && !arch ? " is-pinned" : "") +
    '" data-id="' + esc(d.id) + '">' +
    '<button class="drow-main" type="button" data-act="open">' +
    '<span class="drow-t' + (t ? "" : " is-empty") + '">' + esc(t || "无标题稿件") + "</span>" +
    '<span class="drow-m"><span>posts/' + esc(catOf(d)) + "</span><span>" + proseCount(d.body) + " 字</span><span>" +
    relTime(d.updated) + "</span>" + draftBadges(d, active) + "</span>" + draftSnippet(d, _searchQ) + "</button>" + btns + "</div>";
}

export function renderDrafts() {
  syncDraftTools();
  const list = visibleDrafts();
  const all = allDrafts();
  const arch = all.filter(function (d) { return d.archived; }).length;
  const sticky = all.filter(function (d) { return d.pinned && !d.archived; }).length;
  const clear = $("#d-search-clear");
  if (clear) clear.hidden = !_searchQ;
  $("#drafts-sub").textContent = _searchQ
    ? (list.length ? list.length + " 个结果" : "没有匹配")
    : state.prefs.filter === "archived"
      ? (list.length ? list.length + " 篇" : "没有归档")
      : (list.length ? list.length + " 篇" : "没有稿件") + (sticky ? " · 置顶 " + sticky : "") + (arch ? " · 归档 " + arch : "");
  if (!list.length) {
    const hint = _searchQ ? "没有找到匹配「" + esc(_searchQ) + "」的稿件。"
      : state.prefs.filter === "archived" ? "没有归档的稿件。点稿件行尾的「归档」就会出现在这里。"
      : "还没有稿件，点左上角「新建」开始写。";
    $("#draft-list").innerHTML = '<p class="note">' + hint + "</p>";
    return;
  }
  $("#draft-list").innerHTML = list.map(draftRow).join("");
  _dfHooks.renderMoreSummary();
}

export function openDraft(d, quiet) {
  if (state.cur && state.cur.id !== d.id) {
    saveNow();
    if (isBlank(state.cur)) removeDraft(state.cur.id);
  }
  state.cur = d;
  state.index.active = d.id;
  if (state.index.ids.indexOf(d.id) < 0) state.index.ids.push(d.id);
  try { writeIndex(); } catch (e) { /* surfaced on next save */ }
  _dfHooks.fillFields();
  const pubOut = $("#pub-out");
  if (pubOut) pubOut.innerHTML = "";
  const pubSteps = $("#pub-steps");
  if (pubSteps) pubSteps.hidden = true;
  if (state.body) {
    const c = Math.min(d.caret || 0, state.body.value.length);
    state.body.setSelectionRange(c, c);
    state.body.scrollTop = 0;
  }
  const dn = $("#draft-n");
  if (dn) dn.textContent = state.index.ids.length;
  setSave("ok", d.body || d.title ? "已恢复" : "新稿件", d.updated);
  _dfHooks.syncStageUi();
  if (!quiet) toast(d.title.trim() ? "打开「" + d.title.trim() + "」" : "打开无标题稿件");
}

export function newDraft() {
  if (state.cur && isBlank(state.cur)) {
    _dfHooks.hideSheet(false);
    _dfHooks.setView("write");
    toast("当前已是空白稿件");
    return;
  }
  const d = blankDraft();
  openDraft(d, true);
  state.dirty = true;
  saveNow();
  _dfHooks.hideSheet(false);
  _dfHooks.setView("write");
  toast("新稿件");
}

function normalizeManual() {
  const list = visibleDrafts();
  const seen = {};
  list.forEach(function (d) { seen[d.id] = 1; });
  const rest = allDrafts().filter(function (d) { return !seen[d.id]; }).sort(cmpManual);
  list.concat(rest).forEach(function (d, i) {
    if (d.sortRank === i) return;
    d.sortRank = i;
    persistDraft(d);
  });
}

function reorderDrafts(id, target) {
  const list = visibleDrafts().map(function (d) { return d.id; });
  const from = list.indexOf(id);
  if (from < 0) return;
  list.splice(from, 1);
  target = Math.max(0, Math.min(target, list.length));
  list.splice(target, 0, id);
  const seen = {};
  list.forEach(function (x, i) {
    const d = loadDraft(x);
    if (!d) return;
    seen[x] = 1;
    if (d.sortRank === i) return;
    d.sortRank = i;
    persistDraft(d);
  });
  allDrafts().filter(function (d) { return !seen[d.id]; }).sort(cmpManual)
    .forEach(function (d, i) { d.sortRank = list.length + i; persistDraft(d); });
  renderDrafts();
}

export function bindDrafts() {
  $("#draft-list").addEventListener("click", function (e) {
    if (_suppressClick) { _suppressClick = false; return; }
    const btn = e.target.closest("[data-act]");
    if (!btn) return;
    const row = btn.closest(".drow");
    if (!row) return;
    const id = row.dataset.id;
    const act = btn.dataset.act;
    if (act === "open") {
      if (!state.cur || id !== state.cur.id) { const d = loadDraft(id); if (d) openDraft(d); }
      _dfHooks.hideSheet(false);
      _dfHooks.setView("write");
      return;
    }
    const target = state.cur && state.cur.id === id ? state.cur : loadDraft(id);
    if (!target) return;
    if (act === "pin") {
      target.pinned = !target.pinned;
      persistDraft(target);
      renderDrafts();
      return;
    }
    if (act === "archive") {
      target.archived = true;
      persistDraft(target);
      renderDrafts();
      toast("已归档，右上角 ⋯ → 查看归档文章");
      return;
    }
    if (act === "restore") {
      target.archived = false;
      persistDraft(target);
      renderDrafts();
      toast("已恢复到全部稿件");
      return;
    }
    if (act !== "del") return;
    if (!btn.classList.contains("is-armed")) {
      btn.classList.add("is-armed");
      btn.textContent = "确认删除";
      setTimeout(function () { if (btn.isConnected) { btn.classList.remove("is-armed"); btn.textContent = "删除"; } }, 3000);
      return;
    }
    removeDraft(id);
    if (state.cur && state.cur.id === id) {
      const rest2 = allDrafts();
      state.cur = null;
      openDraft(rest2[0] || blankDraft(), true);
      if (!rest2.length) { state.dirty = true; saveNow(); }
    }
    $("#draft-n").textContent = state.index.ids.length;
    renderDrafts();
    toast("已删除");
  });

  $("#d-menu").addEventListener("click", function () { setMenu(!_menuOpen); });
  $("#d-images").addEventListener("click", function () { setMenu(false); _dfHooks.openImages(); });
  document.addEventListener("click", function (e) {
    if (_menuOpen && !(e.target.closest && e.target.closest(".dmenu"))) setMenu(false);
  });
  $("#d-menu-pop").addEventListener("click", function () { setMenu(false); });
  $("#d-archived").addEventListener("click", function () {
    state.prefs.filter = "archived";
    store.set("prefs", state.prefs);
    setMenu(false);
    resetSearch();
    renderDrafts();
  });
  $("#d-back").addEventListener("click", function () {
    state.prefs.filter = "all";
    store.set("prefs", state.prefs);
    resetSearch();
    renderDrafts();
  });

  (function bindSearch() {
    const input = $("#d-search");
    const clear = $("#d-search-clear");
    const full = $("#d-search-full");
    let timer = 0;
    if (!input || !clear) return;
    if (full) {
      full.addEventListener("click", function () {
        _searchFull = !_searchFull;
        full.setAttribute("aria-pressed", String(_searchFull));
        input.placeholder = _searchFull ? "搜索全文" : "搜索标题";
        renderDrafts();
        input.focus();
      });
    }
    input.addEventListener("input", function () {
      clear.hidden = !input.value;
      clearTimeout(timer);
      timer = setTimeout(function () { _searchQ = input.value.trim(); renderDrafts(); }, 140);
    });
    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        clearTimeout(timer);
        _searchQ = input.value.trim();
        renderDrafts();
        input.blur();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        input.value = "";
        _searchQ = "";
        clear.hidden = true;
        renderDrafts();
      }
    });
    clear.addEventListener("click", function () {
      input.value = "";
      _searchQ = "";
      clear.hidden = true;
      renderDrafts();
      input.focus();
    });
  })();

  $("#d-sort").addEventListener("change", function () {
    const next = this.value;
    if (SORTS.indexOf(next) < 0 || next === state.prefs.sort) return;
    if (next === "manual") { normalizeManual(); toast("手动排序：长按稿件拖动调整顺序"); }
    state.prefs.sort = next;
    store.set("prefs", state.prefs);
    renderDrafts();
  });

  (function bindDrag() {
    const list = $("#draft-list");
    function canDrag() { return state.prefs.sort === "manual" && state.prefs.filter !== "archived"; }
    function targetIndex(y) {
      let idx = 0;
      for (let i = 0; i < _drag.rows.length; i++) {
        if (_drag.rows[i] === _drag.row) continue;
        const b = _drag.rows[i].getBoundingClientRect();
        if (y > b.top + b.height / 2) idx++;
      }
      return idx;
    }
    function start() {
      if (!_drag || !canDrag()) return;
      _drag.active = true;
      _drag.row.classList.add("is-dragging");
      list.classList.add("is-dragging");
      _drag.rows = $$(".drow", list);
      const visible = visibleDrafts();
      let pinned = 0;
      let isPin = false;
      const id = _drag.row.dataset.id;
      visible.forEach(function (d) {
        if (isSticky(d)) pinned++;
        if (d.id === id) isPin = isSticky(d);
      });
      _drag.group = isPin ? "pin" : "plain";
      _drag.min = isPin ? 0 : pinned;
      _drag.max = isPin ? Math.max(0, pinned - 1) : Math.max(_drag.min, _drag.rows.length - 1);
    }
    list.addEventListener("touchstart", function (e) {
      if (!canDrag() || e.touches.length !== 1) return;
      const row = e.target.closest(".drow");
      if (!row || e.target.closest(".drow-pin, .drow-arc")) return;
      const t = e.touches[0];
      _drag = { row: row, y0: t.clientY, timer: 0, active: false, moved: false, target: null };
      _drag.timer = setTimeout(start, 260);
    }, { passive: true });
    list.addEventListener("touchmove", function (e) {
      if (!_drag) return;
      const t = e.touches[0];
      const dy = t.clientY - _drag.y0;
      if (!_drag.active) {
        if (Math.abs(dy) > 8) { clearTimeout(_drag.timer); _drag = null; }
        return;
      }
      e.preventDefault();
      _drag.moved = true;
      _drag.row.style.transform = "translateY(" + dy + "px)";
      _drag.target = Math.max(_drag.min, Math.min(_drag.max, targetIndex(t.clientY)));
      const others = _drag.rows.filter(function (r) { return r !== _drag.row; });
      $$(".drow.is-target", list).forEach(function (r) { r.classList.remove("is-target"); });
      const mark = others[_drag.target] || others[others.length - 1];
      if (mark) mark.classList.add("is-target");
    }, { passive: false });
    function end(cancel) {
      if (!_drag) return;
      clearTimeout(_drag.timer);
      if (_drag.active) {
        _drag.row.style.transform = "";
        _drag.row.classList.remove("is-dragging");
        list.classList.remove("is-dragging");
        $$(".drow.is-target", list).forEach(function (r) { r.classList.remove("is-target"); });
        if (!cancel && _drag.moved && _drag.target != null) reorderDrafts(_drag.row.dataset.id, _drag.target);
        _suppressClick = true;
        setTimeout(function () { _suppressClick = false; }, 400);
      }
      _drag = null;
    }
    list.addEventListener("touchend", function () { end(false); });
    list.addEventListener("touchcancel", function () { end(true); });
  })();

  $("#btn-new").addEventListener("click", newDraft);
  $("#btn-import").addEventListener("click", function () { $("#file-in").click(); });
  $("#file-in").addEventListener("change", function () {
    const f = this.files && this.files[0];
    this.value = "";
    if (!f) return;
    f.text().then(function (text) {
      const d = parseFile(text, f.name);
      d.blogPublish = false;
      openDraft(d, true);
      state.dirty = true;
      saveNow();
      _dfHooks.hideSheet(false);
      _dfHooks.setView("write");
      toast("已导入 " + f.name + "（默认仅本地保存，不自动发布）");
    }, function () { toast("读取失败"); });
  });
}
