import { PFX, PREFS_DEFAULT } from "./constants.js";
import { clock, toast } from "./utils.js";
import { blankDraft, registerFrontmatterHooks, pathOf } from "./frontmatter.js";

export const store = {
  get: function (k) {
    try { return JSON.parse(localStorage.getItem(PFX + k)); } catch (e) { return null; }
  },
  set: function (k, v) {
    localStorage.setItem(PFX + k, JSON.stringify(v));
  },
  del: function (k) {
    try { localStorage.removeItem(PFX + k); } catch (e) { /* ignore */ }
  },
};

export const state = {
  app: null,
  body: null,
  cur: null,
  index: { active: null, ids: [] },
  prefs: Object.assign({}, PREFS_DEFAULT),
  saveTimer: 0,
  dirty: false,
};

let _storeHooks = {
  onSaved: null,
  onRemoved: null,
  onDerived: null,
  onStageChanged: null,
};

export function registerStoreHooks(hooks) {
  Object.assign(_storeHooks, hooks || {});
}

export function initStore(domRefs) {
  if (domRefs) {
    state.app = domRefs.app || null;
    state.body = domRefs.body || null;
  }
  state.index = store.get("index") || { active: null, ids: [] };
  if (!Array.isArray(state.index.ids)) state.index.ids = [];
  const savedPrefs = store.get("prefs") || {};
  state.prefs = Object.assign({}, PREFS_DEFAULT, savedPrefs);

  registerFrontmatterHooks({
    defaultCat: function () { return state.prefs.cat || "toy"; },
    draftPool: function () {
      const pool = state.index.ids.map(function (id) { return store.get("d." + id); }).filter(Boolean);
      if (state.cur) pool.push(state.cur);
      return pool;
    },
  });
}

export function isBlank(d) {
  return !d.title.trim() && !d.body.trim() && !d.tags.length && !d.preview.trim();
}

export function loadDraft(id) {
  const d = store.get("d." + id);
  if (!d) return null;
  const base = blankDraft(true);
  for (const k in base) {
    if (d[k] === undefined) d[k] = base[k];
  }
  d.blogPublish = !!d.blogPublish;
  if (d.sortRank == null || !isFinite(d.sortRank)) d.sortRank = -d.created;
  return d;
}

export function allDrafts() {
  return state.index.ids.map(loadDraft).filter(Boolean).sort(function (a, b) {
    return (b.updated || 0) - (a.updated || 0);
  });
}

export function allLiveDrafts() {
  const map = Object.create(null);
  const list = [];
  state.index.ids.forEach(function (id) {
    const d = (state.cur && state.cur.id === id) ? state.cur : loadDraft(id);
    if (d) {
      map[id] = 1;
      list.push(d);
    }
  });
  if (state.cur && !map[state.cur.id]) list.unshift(state.cur);
  list.sort(function (a, b) { return (b.updated || 0) - (a.updated || 0); });
  return list;
}

export function stagedDrafts() {
  return allLiveDrafts().filter(function (d) {
    return !d.archived && !!d.blogPublish && !isBlank(d);
  });
}

export function writeIndex() {
  store.set("index", state.index);
}

export function setSave(status, text, t) {
  const el = document.getElementById("save");
  if (!el) return;
  el.title = t ? "最近保存 " + clock(t) : "";
  const sc = document.getElementById("save-c");
  if (sc) sc.textContent = t && status === "ok" ? clock(t) : "";
  el.classList.toggle("is-dirty", status === "dirty");
  el.classList.toggle("is-err", status === "err");
  const stEl = document.getElementById("save-t");
  if (stEl) stEl.textContent = text;
}

export function saveNow() {
  clearTimeout(state.saveTimer);
  if (!state.cur || !state.dirty) return true;
  if (state.body) state.cur.caret = state.body.selectionStart || 0;
  try {
    store.set("d." + state.cur.id, state.cur);
    if (state.index.ids.indexOf(state.cur.id) < 0) state.index.ids.push(state.cur.id);
    state.index.active = state.cur.id;
    writeIndex();
    state.dirty = false;
    setSave("ok", "已保存", state.cur.updated);
    const dn = document.getElementById("draft-n");
    if (dn) dn.textContent = state.index.ids.length;
    if (_storeHooks.onSaved) _storeHooks.onSaved(state.cur);
    return true;
  } catch (e) {
    setSave("err", "存储失败");
    toast("本机存储已满或被禁用，请尽快导出");
    return false;
  }
}

export function touch() {
  if (!state.cur) return;
  state.cur.updated = Date.now();
  state.dirty = true;
  setSave("dirty", "编辑中");
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(saveNow, 450);
  if (_storeHooks.onDerived) _storeHooks.onDerived();
}

export function persistDraft(d) {
  if (!d) return;
  if (state.cur && d.id === state.cur.id) {
    if (d !== state.cur) state.cur = d;
    state.dirty = true;
    saveNow();
  } else {
    store.set("d." + d.id, d);
    if (state.index.ids.indexOf(d.id) < 0) {
      state.index.ids.push(d.id);
      writeIndex();
    }
  }
}

export function removeDraft(id) {
  store.del("d." + id);
  state.index.ids = state.index.ids.filter(function (x) { return x !== id; });
  writeIndex();
  if (_storeHooks.onRemoved) _storeHooks.onRemoved(id);
  if (_storeHooks.onStageChanged) _storeHooks.onStageChanged();
}

export function setDraftBlogPublish(draftOrId, on) {
  const target = typeof draftOrId === "string"
    ? (state.cur && state.cur.id === draftOrId ? state.cur : loadDraft(draftOrId))
    : draftOrId;
  if (!target) return null;
  target.blogPublish = !!on;
  target.updated = Date.now();
  persistDraft(target);
  if (_storeHooks.onStageChanged) _storeHooks.onStageChanged(target);
  if (_storeHooks.onDerived) _storeHooks.onDerived();
  return target;
}

export function currentPath() {
  return state.cur ? pathOf(state.cur) : "";
}
