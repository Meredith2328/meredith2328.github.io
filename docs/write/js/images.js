import { IMG_DB, IMG_STORE } from "./constants.js";
import { $, $$, esc, copyText, toast } from "./utils.js";
import { registerAssetUrlResolver } from "./markdown.js";

export const assets = { ready: false, error: "", list: [], refs: Object.create(null) };
const assetFullUrl = Object.create(null);
const assetThumbUrlMap = Object.create(null);

let imgEd = null;
let imgCropSel = null;
let imgCropMode = false;
let imgDelArmed = false;
let imgDelTimer = 0;

let _imgHooks = {
  getCur: function () { return null; },
  allLiveDrafts: function () { return []; },
  loadDraft: function () { return null; },
  persistDraft: function () {},
  saveNow: function () {},
  markDirty: function () {},
  updateDerived: function () {},
  renderPreview: function () {},
  renderExport: function () {},
  showSheet: function () {},
  hideSheet: function () {},
  setView: function () {},
  getBodyEl: function () { return $("#f-body"); },
  replaceRange: null,
};

export function registerImageHooks(hooks) {
  Object.assign(_imgHooks, hooks || {});
}

function idbOpen() {
  return new Promise(function (resolve, reject) {
    if (!window.indexedDB) return reject(new Error("这个浏览器不支持 IndexedDB"));
    const req = indexedDB.open(IMG_DB, 1);
    req.onupgradeneeded = function () {
      const db = req.result;
      if (!db.objectStoreNames.contains(IMG_STORE)) db.createObjectStore(IMG_STORE, { keyPath: "name" });
    };
    req.onsuccess = function () { resolve(req.result); };
    req.onerror = function () { reject(req.error || new Error("无法打开图片库")); };
  });
}

function idbReq(req) {
  return new Promise(function (resolve, reject) {
    req.onsuccess = function () { resolve(req.result); };
    req.onerror = function () { reject(req.error); };
  });
}

function idbStore(mode) {
  return idbOpen().then(function (db) { return db.transaction(IMG_STORE, mode).objectStore(IMG_STORE); });
}

function imgAll() {
  return idbStore("readonly").then(function (s) { return idbReq(s.getAll()); }).then(function (list) {
    return (list || []).sort(function (a, b) { return b.created - a.created; });
  });
}

function imgGet(name) { return idbStore("readonly").then(function (s) { return idbReq(s.get(name)); }); }
function imgPut(rec) { return idbStore("readwrite").then(function (s) { return idbReq(s.put(rec)); }); }
function imgDel(name) { return idbStore("readwrite").then(function (s) { return idbReq(s.delete(name)); }); }

export function assetRec(name) {
  const base = String(name || "").replace(/^.*\//, "");
  return base ? assets.refs[base] || null : null;
}

export function assetUrl(name) {
  const rec = assetRec(name);
  if (!rec) return "";
  if (!assetFullUrl[rec.name]) assetFullUrl[rec.name] = URL.createObjectURL(rec.blob);
  return assetFullUrl[rec.name];
}

export function assetThumb(name) {
  const rec = assetRec(name);
  if (!rec) return "";
  if (rec.thumb) {
    if (!assetThumbUrlMap[rec.name]) assetThumbUrlMap[rec.name] = URL.createObjectURL(rec.thumb);
    return assetThumbUrlMap[rec.name];
  }
  return assetUrl(rec.name);
}

function dropAssetUrls(name) {
  if (assetFullUrl[name]) { URL.revokeObjectURL(assetFullUrl[name]); delete assetFullUrl[name]; }
  if (assetThumbUrlMap[name]) { URL.revokeObjectURL(assetThumbUrlMap[name]); delete assetThumbUrlMap[name]; }
}

function imageSheetOpen() {
  const el = $("#sheet-images");
  return !!el && el.classList.contains("is-open");
}

export function refreshAssets() {
  return imgAll().then(function (list) {
    list.forEach(function (rec) { dropAssetUrls(rec.name); });
    assets.list = list;
    assets.refs = Object.create(null);
    list.forEach(function (rec) { assets.refs[rec.name] = rec; });
    assets.ready = true;
    assets.error = "";
    if (imageSheetOpen()) renderImageSheet();
    const appEl = $("#app");
    if (appEl && appEl.dataset.view === "preview") _imgHooks.renderPreview();
    const exSheet = $("#sheet-export");
    if (exSheet && exSheet.classList.contains("is-open")) _imgHooks.renderExport();
    return list;
  }).catch(function (e) {
    assets.ready = true;
    assets.error = e && e.message ? e.message : String(e);
    if (imageSheetOpen()) renderImageSheet();
    return [];
  });
}

export function bootAssets() {
  registerAssetUrlResolver(assetUrl);
  return refreshAssets();
}

function mirrorAsset(rec) {
  try { if (window.__pilogMirrorAsset) window.__pilogMirrorAsset(rec.name, rec.blob); } catch (e) { /* native hook optional */ }
}

function mirrorDelete(name) {
  try { if (window.__pilogDeleteAsset) window.__pilogDeleteAsset(name); } catch (e) { /* native hook optional */ }
}

function mirrorRename(oldName, rec) {
  try {
    if (window.__pilogRenameAsset) window.__pilogRenameAsset(oldName, rec.name, rec.blob);
    else { mirrorDelete(oldName); mirrorAsset(rec); }
  } catch (e) { /* native hook optional */ }
}

function loadImageEl(blob) {
  return new Promise(function (resolve, reject) {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = function () { resolve({ img: img, url: url }); };
    img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("图片解码失败")); };
    img.src = url;
  });
}

function canvasToBlob(canvas, type, quality) {
  return new Promise(function (resolve, reject) {
    canvas.toBlob(function (b) { if (b) resolve(b); else reject(new Error("图片编码失败")); }, type, quality);
  });
}

function fitCanvas(w, h, max) {
  const s = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)), s: s };
}

function thumbFromCanvas(src) {
  const t = fitCanvas(src.width, src.height, 360);
  const c = document.createElement("canvas");
  c.width = t.w;
  c.height = t.h;
  c.getContext("2d").drawImage(src, 0, 0, t.w, t.h);
  return canvasToBlob(c, "image/jpeg", 0.8);
}

export function sizeLabel(n) {
  return n >= 1024 * 1024 ? (n / 1048576).toFixed(1) + " MB" : Math.round((n || 0) / 1024) + " KB";
}

function assetFileName(mime) {
  const ext = mime === "image/png" ? "png" : "jpg";
  const d = new Date();
  const p = function (n) { return (n < 10 ? "0" : "") + n; };
  const stamp = d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "-" + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  return "img-" + stamp + "-" + Math.random().toString(36).slice(2, 6) + "." + ext;
}

async function ingestImageFile(file) {
  if (!file || !/^image\//i.test(file.type || "")) return null;
  const loaded = await loadImageEl(file);
  try {
    const size = fitCanvas(loaded.img.naturalWidth || loaded.img.width, loaded.img.naturalHeight || loaded.img.height, 2000);
    const c = document.createElement("canvas");
    c.width = size.w;
    c.height = size.h;
    c.getContext("2d").drawImage(loaded.img, 0, 0, size.w, size.h);
    const mime = /png|webp/i.test(file.type || "") ? "image/png" : "image/jpeg";
    const blob = await canvasToBlob(c, mime, 0.86);
    const thumb = await thumbFromCanvas(c);
    const rec = {
      name: assetFileName(mime),
      type: mime,
      blob: blob,
      thumb: thumb,
      w: size.w,
      h: size.h,
      bytes: blob.size,
      created: Date.now(),
      updated: Date.now(),
    };
    await imgPut(rec);
    mirrorAsset(rec);
    return rec;
  } finally {
    URL.revokeObjectURL(loaded.url);
  }
}

async function ingestImageFiles(files) {
  const list = Array.prototype.slice.call(files || []);
  let added = 0;
  let failed = 0;
  let last = null;
  for (let i = 0; i < list.length; i++) {
    try {
      const rec = await ingestImageFile(list[i]);
      if (rec) { added++; last = rec; }
    } catch (e) { failed++; }
  }
  if (added) {
    await refreshAssets();
    toast("已导入 " + added + " 张图片" + (failed ? "，失败 " + failed : ""));
    if (added === 1 && last) openImageEditor(last.name);
  } else {
    toast(failed ? "图片导入失败，请换一张试试" : "请选择图片文件");
  }
}

function resetImageDelete() {
  imgDelArmed = false;
  clearTimeout(imgDelTimer);
  const b = $("#img-del");
  if (b) { b.textContent = "删除"; b.classList.remove("is-armed"); }
}

export function renderImageSheet() {
  const sub = $("#images-sub");
  if (sub) sub.textContent = assets.error ? "不可用" : assets.list.length ? assets.list.length + " 张" : "本机图片";
  const grid = $("#img-grid");
  const empty = $("#img-empty");
  if (!grid || !empty) return;
  if (assets.error) {
    grid.hidden = true;
    empty.hidden = false;
    empty.textContent = "图片库不可用：" + assets.error;
    $("#img-editor").hidden = true;
    return;
  }
  grid.hidden = !!imgEd;
  empty.hidden = !!imgEd || !!assets.list.length;
  grid.innerHTML = assets.list.map(function (rec) {
    return '<button class="img-cell" type="button" data-img-name="' + esc(rec.name) + '">' +
      '<img src="' + assetThumb(rec.name) + '" alt="">' +
      "<b>" + esc(rec.name) + "</b><small>" + rec.w + "×" + rec.h + " · " + sizeLabel(rec.bytes) + "</small></button>";
  }).join("");
  if (!assets.list.length) empty.textContent = "还没有图片。拍照、从相册选择，或把图片拖进来。";
}

export function showImageGallery() {
  imgEd = null;
  imgCropSel = null;
  imgCropMode = false;
  $("#img-editor").hidden = true;
  $("#img-crop").hidden = true;
  $("#img-rename-row").hidden = true;
  resetImageDelete();
  renderImageSheet();
}

export function openImages() {
  if (document.documentElement.classList.contains("is-vault")) {
    toast("私密库暂不支持图片（图片库没有加密）");
    return;
  }
  showImageGallery();
  _imgHooks.showSheet("images");
  refreshAssets();
}

function positionCropOverlay() {
  const ov = $("#img-crop");
  const c = $("#img-canvas");
  const stage = $("#img-stage");
  if (!imgEd || !imgCropSel) { ov.hidden = true; return; }
  const cr = c.getBoundingClientRect();
  const sr = stage.getBoundingClientRect();
  const s = imgEd.scale;
  ov.hidden = false;
  ov.style.left = (cr.left - sr.left + imgCropSel.x * s) + "px";
  ov.style.top = (cr.top - sr.top + imgCropSel.y * s) + "px";
  ov.style.width = Math.max(1, imgCropSel.w * s) + "px";
  ov.style.height = Math.max(1, imgCropSel.h * s) + "px";
}

function workPoint(clientX, clientY) {
  const c = $("#img-canvas");
  const r = c.getBoundingClientRect();
  const x = (clientX - r.left) / Math.max(1, r.width) * imgEd.work.width;
  const y = (clientY - r.top) / Math.max(1, r.height) * imgEd.work.height;
  return { x: Math.max(0, Math.min(imgEd.work.width, x)), y: Math.max(0, Math.min(imgEd.work.height, y)) };
}

function syncCropTool() {
  $("#img-crop-tool").classList.toggle("on", imgCropMode);
  $("#img-crop-apply").hidden = !imgCropSel;
}

function updateImageInfo() {
  if (!imgEd) return;
  const c = imgEd.work;
  $("#img-info").textContent = c.width + "×" + c.height + " · " + sizeLabel(imgEd.rec.bytes) + (imgEd.dirty ? " · 未保存" : "");
}

function imgRender() {
  if (!imgEd) return;
  const stage = $("#img-stage");
  const c = $("#img-canvas");
  const work = imgEd.work;
  const availW = Math.max(120, stage.clientWidth - 4);
  const availH = Math.max(140, Math.min(window.innerHeight * 0.38, 420));
  const s = Math.min(availW / work.width, availH / work.height);
  c.width = Math.max(1, Math.round(work.width * s));
  c.height = Math.max(1, Math.round(work.height * s));
  c.style.width = c.width + "px";
  c.style.height = c.height + "px";
  const g = c.getContext("2d");
  g.imageSmoothingEnabled = true;
  g.drawImage(work, 0, 0, c.width, c.height);
  imgEd.scale = s;
  positionCropOverlay();
}

function imgSetWork(c) {
  if (!imgEd) return;
  imgEd.work = c;
  imgEd.dirty = true;
  imgCropSel = null;
  imgCropMode = false;
  $("#img-crop").hidden = true;
  syncCropTool();
  imgRender();
  updateImageInfo();
}

function openImageEditor(name) {
  imgGet(name).then(function (rec) {
    if (!rec) { toast("图片不存在"); showImageGallery(); return; }
    loadImageEl(rec.blob).then(function (loaded) {
      const c = document.createElement("canvas");
      c.width = rec.w || loaded.img.naturalWidth;
      c.height = rec.h || loaded.img.naturalHeight;
      c.getContext("2d").drawImage(loaded.img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(loaded.url);
      imgEd = { rec: rec, work: c, dirty: false, scale: 1 };
      imgCropSel = null;
      imgCropMode = false;
      $("#img-grid").hidden = true;
      $("#img-empty").hidden = true;
      $("#img-editor").hidden = false;
      $("#img-name").textContent = rec.name;
      $("#img-long").value = "0";
      $("#img-crop").hidden = true;
      $("#img-crop-apply").hidden = true;
      $("#img-rename-row").hidden = true;
      resetImageDelete();
      syncCropTool();
      updateImageInfo();
      imgRender();
    }).catch(function () { toast("图片读取失败"); });
  });
}

function imgRotate(dir) {
  if (!imgEd) return;
  const w = imgEd.work.width;
  const h = imgEd.work.height;
  const c = document.createElement("canvas");
  c.width = h;
  c.height = w;
  const g = c.getContext("2d");
  g.translate(h / 2, w / 2);
  g.rotate(dir * Math.PI / 2);
  g.drawImage(imgEd.work, -w / 2, -h / 2);
  imgSetWork(c);
}

function imgFlip(horizontal) {
  if (!imgEd) return;
  const w = imgEd.work.width;
  const h = imgEd.work.height;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d");
  g.translate(horizontal ? w : 0, horizontal ? 0 : h);
  g.scale(horizontal ? -1 : 1, horizontal ? 1 : -1);
  g.drawImage(imgEd.work, 0, 0);
  imgSetWork(c);
}

function imgApplyCrop() {
  if (!imgEd || !imgCropSel) return;
  const s = imgCropSel;
  const w = Math.max(1, Math.round(s.w));
  const h = Math.max(1, Math.round(s.h));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  c.getContext("2d").drawImage(imgEd.work, Math.round(s.x), Math.round(s.y), w, h, 0, 0, w, h);
  imgSetWork(c);
}

async function saveImageEdits() {
  if (!imgEd) return false;
  const longEdge = parseInt($("#img-long").value, 10) || 0;
  let work = imgEd.work;
  if (longEdge && Math.max(work.width, work.height) > longEdge) {
    const fit = fitCanvas(work.width, work.height, longEdge);
    const rc = document.createElement("canvas");
    rc.width = fit.w;
    rc.height = fit.h;
    rc.getContext("2d").drawImage(work, 0, 0, fit.w, fit.h);
    work = rc;
  }
  const mime = /png/i.test(imgEd.rec.type || "") ? "image/png" : "image/jpeg";
  const blob = await canvasToBlob(work, mime, 0.86);
  const thumb = await thumbFromCanvas(work);
  const rec = Object.assign({}, imgEd.rec, {
    blob: blob,
    thumb: thumb,
    type: mime,
    w: work.width,
    h: work.height,
    bytes: blob.size,
    updated: Date.now(),
  });
  await imgPut(rec);
  mirrorAsset(rec);
  imgEd.rec = rec;
  imgEd.work = work;
  imgEd.dirty = false;
  await refreshAssets();
  $("#img-name").textContent = rec.name;
  updateImageInfo();
  toast("图片已保存");
  return true;
}

export function insertImageRef(name) {
  const body = _imgHooks.getBodyEl();
  if (!body) return;
  const ref = "![[" + name + "]]";
  const v = body.value;
  const a = body.selectionStart;
  const b = body.selectionEnd;
  const pre = a === 0 || v[a - 1] === "\n" ? (a > 1 && v[a - 2] !== "\n" ? "\n" : "") : "\n\n";
  const post = v[b] === "\n" || b === v.length ? "" : "\n";
  if (_imgHooks.replaceRange) _imgHooks.replaceRange(a, b, pre + ref + post, a + pre.length + ref.length);
  toast("已插入图片引用");
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  toast("已下载 " + name);
}

export function shareImage(rec) {
  if (window.__pilogShareAsset) {
    try {
      Promise.resolve(window.__pilogShareAsset(rec.name, rec.blob)).catch(function () { downloadBlob(rec.blob, rec.name); });
      return;
    } catch (e) { /* fall back to download */ }
  }
  downloadBlob(rec.blob, rec.name);
}

export function scanImageRefs(text) {
  const out = [];
  const seen = Object.create(null);
  function add(n) {
    n = String(n || "").trim().replace(/^.*\//, "");
    if (!n || !assets.refs[n] || seen[n]) return;
    seen[n] = 1;
    out.push(n);
  }
  String(text || "").replace(/!\[\[([^\]|]+?)(?:\|[^\]]*)?\]\]/g, function (m, n) { add(n); return m; });
  String(text || "").replace(/!\[[^\]]*\]\(\s*<?([^)\s>]+)>?/g, function (m, u) { add(u); return m; });
  return out;
}

export function assetsForDraft(d) {
  if (!d) return [];
  const names = scanImageRefs((d.body || "") + "\n" + (d.preview || ""));
  function fieldName(value) {
    const base = String(value || "").trim().replace(/^.*\//, "");
    return base && assets.refs[base] ? base : "";
  }
  [fieldName(d.previewImage), fieldName(d.featurePath)].forEach(function (n) {
    if (n && names.indexOf(n) < 0) names.push(n);
  });
  return names.map(function (n) { return assets.refs[n]; }).filter(Boolean);
}

async function renameImage(rec, next) {
  if (!next || next === rec.name) return;
  const ext = (rec.name.match(/\.([A-Za-z0-9]+)$/) || [])[1] || "png";
  let name = String(next).trim().replace(/[\\/:*?"<>|\s]+/g, "-").replace(/^[-.]+|[-.]+$/g, "");
  if (!name) return;
  if (!/\.[A-Za-z0-9]+$/.test(name)) name += "." + ext;
  if (name === rec.name) return;
  if (assets.refs[name]) { toast("已经有同名图片"); return; }
  const nrec = Object.assign({}, rec, { name: name, updated: Date.now() });
  await imgPut(nrec);
  await imgDel(rec.name);
  let changed = 0;
  const cur = _imgHooks.getCur();
  _imgHooks.allLiveDrafts().forEach(function (d) {
    if (!d) return;
    const bodyText = d.body.split(rec.name).join(name);
    const preview = (d.preview || "").split(rec.name).join(name);
    const previewImage = (d.previewImage || "").split(rec.name).join(name);
    const featurePath = (d.featurePath || "").split(rec.name).join(name);
    if (bodyText !== d.body || preview !== d.preview || previewImage !== d.previewImage || featurePath !== d.featurePath) {
      d.body = bodyText;
      d.preview = preview;
      d.previewImage = previewImage;
      d.featurePath = featurePath;
      d.updated = Date.now();
      if (cur && d.id === cur.id) {
        const body = _imgHooks.getBodyEl();
        if (body) body.value = bodyText;
        const fp = $("#f-preview");
        if (fp) fp.value = preview;
        const fi = $("#f-pimg");
        if (fi) fi.value = previewImage;
        const ff = $("#f-fpath");
        if (ff) ff.value = featurePath;
        _imgHooks.markDirty();
        _imgHooks.saveNow();
        _imgHooks.updateDerived();
      } else {
        _imgHooks.persistDraft(d);
      }
      changed++;
    }
  });
  mirrorRename(rec.name, nrec);
  await refreshAssets();
  openImageEditor(name);
  toast(changed ? "已重命名，并更新了 " + changed + " 篇稿件" : "已重命名");
}

function startImageRename() {
  if (!imgEd) return;
  const row = $("#img-rename-row");
  const input = $("#img-rename-in");
  row.hidden = false;
  input.value = imgEd.rec.name;
  input.focus();
  try { input.select(); } catch (e) { /* older WebView */ }
}

function cancelImageRename() {
  $("#img-rename-row").hidden = true;
}

function imageRefCount(name) {
  return _imgHooks.allLiveDrafts().filter(function (d) {
    return d && (d.body.indexOf(name) >= 0 || (d.previewImage || "").indexOf(name) >= 0);
  }).length;
}

function armImageDelete() {
  if (!imgEd) return;
  resetImageDelete();
  imgDelArmed = true;
  const b = $("#img-del");
  b.textContent = "再点一次删除";
  b.classList.add("is-armed");
  const count = imageRefCount(imgEd.rec.name);
  toast(count ? "有 " + count + " 篇稿件引用了它，再点一次确认删除" : "再点一次确认删除");
  imgDelTimer = setTimeout(resetImageDelete, 4000);
}

async function deleteImage(rec) {
  const count = imageRefCount(rec.name);
  await imgDel(rec.name);
  dropAssetUrls(rec.name);
  mirrorDelete(rec.name);
  imgEd = null;
  imgCropSel = null;
  imgCropMode = false;
  resetImageDelete();
  $("#img-editor").hidden = true;
  await refreshAssets();
  showImageGallery();
  toast(count ? "已删除图片，引用它的 " + count + " 篇稿件需要手动处理" : "已删除图片");
}

export function getImageEditorInfo() {
  return imgEd && { name: imgEd.rec.name, w: imgEd.work.width, h: imgEd.work.height, dirty: imgEd.dirty };
}

export function bindImageManager() {
  const pick = $("#img-file");
  const camera = $("#img-camera-in");
  const stage = $("#img-stage");
  $("#img-camera").addEventListener("click", function () { camera.click(); });
  $("#img-pick").addEventListener("click", function () { pick.click(); });
  camera.addEventListener("change", function () { ingestImageFiles(camera.files); camera.value = ""; });
  pick.addEventListener("change", function () { ingestImageFiles(pick.files); pick.value = ""; });
  $("#img-grid").addEventListener("click", function (e) {
    const cell = e.target.closest("[data-img-name]");
    if (cell) openImageEditor(cell.dataset.imgName);
  });
  $("#img-back").addEventListener("click", showImageGallery);
  $("#img-crop-tool").addEventListener("click", function () {
    imgCropMode = !imgCropMode;
    imgCropSel = null;
    $("#img-crop").hidden = true;
    syncCropTool();
  });
  $("#img-crop-apply").addEventListener("click", imgApplyCrop);
  $$(".img-tool[data-img]").forEach(function (b) {
    const k = b.dataset.img;
    if (k === "crop") return;
    b.addEventListener("click", function () {
      if (k === "rotl") imgRotate(-1);
      else if (k === "rotr") imgRotate(1);
      else if (k === "fliph") imgFlip(true);
      else if (k === "flipv") imgFlip(false);
    });
  });

  let cropDrag = null;
  stage.addEventListener("pointerdown", function (e) {
    if (!imgEd || !imgCropMode) return;
    const p = workPoint(e.clientX, e.clientY);
    cropDrag = { x0: p.x, y0: p.y };
    imgCropSel = { x: p.x, y: p.y, w: 1, h: 1 };
    try { stage.setPointerCapture(e.pointerId); } catch (err) { /* older WebView */ }
    e.preventDefault();
    positionCropOverlay();
  });
  stage.addEventListener("pointermove", function (e) {
    if (!cropDrag || !imgEd) return;
    const p = workPoint(e.clientX, e.clientY);
    imgCropSel = {
      x: Math.min(cropDrag.x0, p.x),
      y: Math.min(cropDrag.y0, p.y),
      w: Math.abs(p.x - cropDrag.x0),
      h: Math.abs(p.y - cropDrag.y0),
    };
    positionCropOverlay();
  });
  stage.addEventListener("pointerup", function () {
    if (!cropDrag) return;
    cropDrag = null;
    if (!imgCropSel || imgCropSel.w < 8 || imgCropSel.h < 8) imgCropSel = null;
    syncCropTool();
    positionCropOverlay();
  });
  stage.addEventListener("pointercancel", function () { cropDrag = null; });

  $("#img-apply").addEventListener("click", function () {
    saveImageEdits().catch(function (e) { toast("保存失败：" + (e.message || e)); });
  });
  $("#img-reset").addEventListener("click", function () { if (imgEd) openImageEditor(imgEd.rec.name); });
  $("#img-insert").addEventListener("click", function () {
    if (!imgEd) return;
    const rec = imgEd.rec;
    (imgEd.dirty ? saveImageEdits() : Promise.resolve()).then(function () {
      insertImageRef(rec.name);
      _imgHooks.hideSheet(false);
      _imgHooks.setView("write");
      const body = _imgHooks.getBodyEl();
      if (body) body.focus();
    }).catch(function (e) { toast("保存失败：" + (e.message || e)); });
  });
  $("#img-copy").addEventListener("click", function () { if (imgEd) copyText("![[" + imgEd.rec.name + "]]", "已复制图片引用"); });
  $("#img-cover").addEventListener("click", function () {
    const cur = _imgHooks.getCur();
    if (!imgEd || !cur) return;
    cur.previewImage = "assets/" + imgEd.rec.name;
    const fimg = $("#f-pimg");
    if (fimg) fimg.value = cur.previewImage;
    _imgHooks.markDirty();
    _imgHooks.saveNow();
    _imgHooks.updateDerived();
    toast("已设为首页卡片预览图");
  });
  $("#img-share").addEventListener("click", function () { if (imgEd) shareImage(imgEd.rec); });
  $("#img-rename").addEventListener("click", startImageRename);
  $("#img-rename-cancel").addEventListener("click", cancelImageRename);
  $("#img-rename-ok").addEventListener("click", function () {
    if (!imgEd) return;
    const rec = imgEd.rec;
    const input = $("#img-rename-in");
    cancelImageRename();
    renameImage(rec, input.value).catch(function (e) { toast("重命名失败：" + (e.message || e)); });
  });
  $("#img-rename-in").addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      $("#img-rename-ok").click();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancelImageRename();
    }
  });
  $("#img-del").addEventListener("click", function () {
    if (!imgEd) return;
    if (imgDelArmed) deleteImage(imgEd.rec).catch(function (e) { toast("删除失败：" + (e.message || e)); });
    else armImageDelete();
  });
  $("#img-long").addEventListener("change", updateImageInfo);
  $("#ex-images").addEventListener("click", function (e) {
    const b = e.target.closest("[data-img-dl]");
    const rec = b && assets.refs[b.dataset.imgDl];
    if (rec) shareImage(rec);
  });
  $("#sheet-images").addEventListener("click", function (e) {
    if (e.target.closest("[data-close]")) showImageGallery();
  });
  const sheet = $("#sheet-images");
  sheet.addEventListener("dragover", function (e) {
    if (e.dataTransfer && e.dataTransfer.types && Array.prototype.indexOf.call(e.dataTransfer.types, "Files") >= 0) e.preventDefault();
  });
  sheet.addEventListener("drop", function (e) {
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
      e.preventDefault();
      ingestImageFiles(e.dataTransfer.files);
    }
  });
  document.addEventListener("paste", function (e) {
    if (!imageSheetOpen()) return;
    const items = (e.clipboardData && e.clipboardData.items) || [];
    const files = [];
    for (let i = 0; i < items.length; i++) {
      if (items[i].type && /^image\//.test(items[i].type)) {
        const f = items[i].getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length) { e.preventDefault(); ingestImageFiles(files); }
  });
  if (navigator.clipboard && navigator.clipboard.read) {
    $("#img-paste").hidden = false;
    $("#img-paste").addEventListener("click", function () {
      navigator.clipboard.read().then(function (items) {
        items.forEach(function (it) {
          it.types.forEach(function (t) {
            if (!/^image\//.test(t)) return;
            it.getType(t).then(function (b) { ingestImageFiles([new File([b], "clipboard.png", { type: t })]); }).catch(function () {});
          });
        });
      }).catch(function () { toast("剪贴板里没有图片或没有读取权限"); });
    });
  }
  window.addEventListener("resize", function () { if (imageSheetOpen() && imgEd) imgRender(); });
}
