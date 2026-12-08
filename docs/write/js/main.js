import { PFX, PIX } from "./constants.js";
import { $, $$, pixSvg, toast } from "./utils.js";
import { getPlatform } from "./platform.js";
import { blankDraft, buildFile, parseFile, fromRemote, pathOf } from "./frontmatter.js";
import { renderMarkdown } from "./markdown.js";
import {
  store, state, initStore, registerStoreHooks, allDrafts, allLiveDrafts, loadDraft, persistDraft, saveNow, setSave, setDraftBlogPublish,
} from "./store.js";
import {
  assets, bootAssets, scanImageRefs, insertImageRef, getImageEditorInfo, openImages, registerImageHooks, bindImageManager,
} from "./images.js";
import {
  registerPrHooks, bindPrHandlers, publishPlan, prTitle, prBody, publish, preparePublishReview, loadRemote, normPath,
} from "./connectors/gh-pr.js";
import { resolveCloudBase } from "./connectors/hub.js";
import {
  syncCfg, registerRegistryHooks, initConnectors, bindConnectors, buildSyncApi,
  syncFlush, syncScheduleDraft, syncDropDraft, renderSyncControls, renderMoreSummary,
  normVaultPath, loadVaultPath, queueKeys, syncConfigured,
} from "./connectors/registry.js";
import {
  registerSitePreviewHooks, bindSitePreview, openSitePreview, navigateSite, getSitePreviewState,
} from "./site-preview.js";
import { registerDraftHooks, bindDrafts, openDraft } from "./drafts.js";
import {
  bindEditor, fillFields, updateDerived, scheduleDerived, renderPreview, renderExport, renderCats,
  showSheet, hideSheet, setView, replaceRange, fit, syncPointer, syncThemeBtn, syncPvSeg, syncStageUi,
  markExported, isCoarsePointer,
} from "./editor.js";

function renderIconsAndFavicon() {
  $$("[data-pix]").forEach(function (el) {
    if (PIX[el.dataset.pix]) el.innerHTML = pixSvg(PIX[el.dataset.pix]);
  });
  const svg = pixSvg(PIX.dino).replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" ').replace("currentColor", "#3c4043");
  const link = document.createElement("link");
  link.rel = "icon";
  link.href = "data:image/svg+xml," + encodeURIComponent(svg);
  document.head.appendChild(link);
}

async function boot() {
  renderIconsAndFavicon();
  const platform = getPlatform();
  await platform.beforeBoot();

  initStore({ app: $("#app"), body: $("#f-body") });

  registerStoreHooks({
    onSaved: syncScheduleDraft,
    onRemoved: syncDropDraft,
    onDerived: scheduleDerived,
    onStageChanged: function () { syncStageUi(true); },
  });
  registerImageHooks({
    getCur: function () { return state.cur; },
    allLiveDrafts: allLiveDrafts,
    loadDraft: loadDraft,
    persistDraft: persistDraft,
    saveNow: saveNow,
    markDirty: function () { state.dirty = true; },
    updateDerived: updateDerived,
    renderPreview: renderPreview,
    renderExport: renderExport,
    showSheet: showSheet,
    hideSheet: hideSheet,
    setView: setView,
    getBodyEl: function () { return state.body; },
    replaceRange: replaceRange,
  });
  registerPrHooks({
    isPubEnabled: function () { return syncCfg.pubEnabled !== false; },
    openDraft: openDraft,
    showSheet: showSheet,
    hideSheet: hideSheet,
    setView: setView,
    renderMoreSummary: renderMoreSummary,
    renderStageStatus: function () { syncStageUi(false); },
    openConnectors: function () { showSheet("connectors"); },
  });
  registerRegistryHooks({
    openDraft: openDraft,
    showSheet: showSheet,
    hideSheet: hideSheet,
    setView: setView,
    renderStageStatus: function () { syncStageUi(false); },
  });
  registerSitePreviewHooks({
    openDraft: openDraft,
    setView: setView,
    hideSheet: hideSheet,
    syncPvSeg: function () {
      store.set("prefs", state.prefs);
      syncPvSeg();
    },
  });
  registerDraftHooks({
    fillFields: fillFields,
    hideSheet: hideSheet,
    setView: setView,
    openImages: openImages,
    renderMoreSummary: renderMoreSummary,
    syncThemeBtn: syncThemeBtn,
    syncStageUi: function () { syncStageUi(false); },
  });

  initConnectors();
  bindEditor();
  bindDrafts();
  bindImageManager();
  bindPrHandlers();
  bindConnectors();
  bindSitePreview();

  const pickBtn = $("#btn-open-site-pick");
  if (pickBtn) {
    pickBtn.addEventListener("click", function () {
      openSitePreview({ pickMode: true, rel: "index.html" });
    });
  }

  syncPointer();
  syncThemeBtn();
  syncPvSeg();
  fit();

  let start = state.index.active && loadDraft(state.index.active);
  if (!start) start = allDrafts()[0];
  if (!start) { start = blankDraft(); state.dirty = true; }
  openDraft(start, true);
  if (state.dirty) saveNow();
  bootAssets();

  if (state.prefs.view && state.prefs.view !== "write") setView(state.prefs.view);
  if (!state.prefs.gestureHint && isCoarsePointer()) {
    state.prefs.gestureHint = 1;
    store.set("prefs", state.prefs);
    setTimeout(function () { toast("左右滑动可切换 信息 / 写作 / 预览"); }, 700);
  }

  try {
    localStorage.setItem(PFX + "probe", "1");
    localStorage.removeItem(PFX + "probe");
  } catch (e) {
    setSave("err", "无法本地保存");
    toast("此浏览器禁止本地存储，内容不会自动保存");
  }

  document.addEventListener("visibilitychange", function () { if (document.hidden) saveNow(); });
  window.addEventListener("pagehide", saveNow);

  renderSyncControls();
  syncStageUi();
  if (queueKeys().length && syncConfigured() && navigator.onLine !== false) {
    setTimeout(function () { syncFlush(); }, 400);
  }

  const brand = $("#brand");
  if (/^https?:$/.test(location.protocol) && !(window.Capacitor || (window.PilogPlatform && window.PilogPlatform.isNative))) {
    if (brand) { brand.href = "../"; brand.title = "返回博客"; }
  } else if (brand) {
    brand.title = "预览 Pilog 整站";
    brand.addEventListener("click", function (e) {
      e.preventDefault();
      openSitePreview({ pickMode: false, rel: "index.html" });
    });
  }

  const askPath = new URLSearchParams(location.search).get("path");
  if (askPath !== null) {
    try { history.replaceState(history.state, "", location.pathname + location.hash); } catch (e) { /* file:// */ }
    const vPath = !normPath(askPath) ? normVaultPath(askPath) : "";
    if (vPath && (syncCfg.mode === "cloud" || (!syncConfigured() && resolveCloudBase(syncCfg.cloudUrl)))) loadVaultPath(vPath);
    else loadRemote(askPath);
  }

  if (/^https?:$/.test(location.protocol)) {
    fetch("/api/tree", { credentials: "same-origin" }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
      if (!j || !j.dirs) return;
      const found = [];
      (function walk(nodes) {
        (nodes || []).forEach(function (nd) {
          if (/^posts\//.test(nd.path) && !/(^|\/)(assets|post-images|images?)(\/|$)/.test(nd.path.slice(6))) {
            found.push(nd.path.slice(6));
          }
          walk(nd.children);
        });
      })(j.dirs);
      window.__pilogCats = found;
      renderCats();
    }).catch(function () { /* offline or not pilog dev server */ });
  }

  window.__pilogWrite = {
    render: renderMarkdown,
    build: function () { return buildFile(state.cur); },
    parse: parseFile,
    current: function () { return state.cur; },
    plan: function () {
      const p = publishPlan(state.cur);
      p.prTitle = prTitle(p, false);
      p.prBody = prBody(p, state.cur, false);
      return p;
    },
    stage: function (on, id) {
      return setDraftBlogPublish(id || state.cur, on !== false);
    },
    reviewDiff: function (opts) {
      return preparePublishReview(opts || {});
    },
    publish: publish,
    load: loadRemote,
    fromRemote: fromRemote,
    normPath: normPath,
    buildOf: buildFile,
    pathOf: pathOf,
    markExported: markExported,
    open: function (id) {
      const d = loadDraft(id);
      if (d) {
        openDraft(d, true);
        state.dirty = true;
        saveNow();
        hideSheet(false);
        setView("write");
      }
      return d;
    },
    showSheet: showSheet,
    sync: buildSyncApi(),
    site: {
      open: openSitePreview,
      nav: navigateSite,
      state: getSitePreviewState,
    },
    images: {
      open: openImages,
      list: function () {
        return assets.list.map(function (r) { return { name: r.name, w: r.w, h: r.h, bytes: r.bytes, type: r.type }; });
      },
      ready: function () { return assets.ready; },
      scan: function (text) { return scanImageRefs(text); },
      insert: insertImageRef,
      editor: getImageEditorInfo,
    },
  };

  platform.afterBoot(window.__pilogWrite);
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
else boot();
