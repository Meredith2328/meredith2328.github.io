import { SYNC_CFG_DEFAULT, GH_DEFAULT } from "../constants.js";
import { $, $$, esc, relTime, gitBlobSha1, toast } from "../utils.js";
import { cleanSlug, slugOf, catOf, buildFile, parseFile, effectiveView } from "../frontmatter.js";
import {
  store, state, isBlank, loadDraft, allLiveDrafts, stagedDrafts, saveNow, writeIndex, setDraftBlogPublish,
} from "../store.js";
import { assetsForDraft } from "../images.js";
import {
  GH, setGhTarget, repoSlugOf, tok, cloudTok, tokState, maskToken, GhError, ghReq, ghMsg, isTokenProblem,
} from "./credentials.js";
import {
  detectCloudBase, resolveCloudBase, hubConfigured, hubPing, hubPullTree, hubPullFile, hubUploadAssets, hubPushFile,
} from "./hub.js";
import {
  cleanVaultDir, ghVaultConfigured, ghVaultPing, ghVaultPullTree, ghVaultPullFile, ghVaultUploadAssets, ghVaultPushFile,
} from "./gh-vault.js";
import {
  remote, pk, invalidateBaselineCache, clearPkTree, renderPublish, preparePublishReview, loadRemote, pkStart, pkIdle,
} from "./gh-pr.js";

export let syncCfg = Object.assign({}, SYNC_CFG_DEFAULT);
export let syncQueue = {};
export const syncRT = {
  busy: false,
  pending: false,
  timer: 0,
  backoffTimer: 0,
  lastErr: "",
  lastOkAt: 0,
  conflict: null,
  conflictSaved: {},
  remoteAssets: null,
  flushPromise: null,
};

let _rmSource = "gh-pr";
let _rmVaultItems = [];

let _regHooks = {
  openDraft: function () {},
  showSheet: function () {},
  hideSheet: function () {},
  setView: function () {},
  renderStageStatus: function () {},
};

export function registerRegistryHooks(hooks) {
  Object.assign(_regHooks, hooks || {});
}

export function loadSyncCfg() {
  const saved = store.get("syncCfg");
  const cfg = Object.assign({}, SYNC_CFG_DEFAULT, saved || {});
  if (!saved) {
    const autoUrl = detectCloudBase();
    if (autoUrl) cfg.cloudUrl = autoUrl;
  }
  return cfg;
}

export function saveSyncCfg() {
  store.set("syncCfg", syncCfg);
  setGhTarget(syncCfg.pubRepo, syncCfg.pubBase);
}

export function saveSyncQueue() {
  store.set("syncQueue", syncQueue);
}

export function queueKeys() {
  return Object.keys(syncQueue).filter(function (k) { return syncQueue[k] && syncQueue[k].id; });
}

export function syncConfigured(cfg) {
  cfg = cfg || syncCfg;
  if (!cfg || cfg.mode === "off") return false;
  if (cfg.mode === "cloud") return hubConfigured(cfg);
  if (cfg.mode === "github") return ghVaultConfigured(cfg);
  return false;
}

export function isPubEnabled() {
  return syncCfg.pubEnabled !== false;
}

export function normVaultPath(raw) {
  let s = String(raw || "").trim();
  if (!s) return "";
  try { s = decodeURIComponent(s); } catch (e) { /* keep */ }
  const base = resolveCloudBase(syncCfg.cloudUrl);
  if (base) {
    try {
      const bp = new URL(base).pathname.replace(/^\/+|\/+$/g, "");
      let clean = s.replace(/^[a-z]+:\/\/[^/]+/i, "").replace(/[?#].*$/, "").replace(/\\/g, "/").replace(/^\/+/, "");
      if (bp && (clean.indexOf(bp + "/") === 0)) clean = clean.slice(bp.length + 1);
      s = clean;
    } catch (e) { /* keep */ }
  }
  s = s.replace(/^[a-z]+:\/\/[^/]+/i, "").replace(/[?#].*$/, "").replace(/\\/g, "/").replace(/^\/+/, "");
  s = s.replace(/\.html$/i, ".md");
  if (!/^(?:[^/]+\/)*[^/]+\.md$/i.test(s)) return "";
  if (s.split("/").some(function (p) { return !p || p[0] === "."; })) return "";
  return s;
}

export function vaultPathOf(d) {
  d = d || state.cur;
  const cat = catOf(d);
  const slug = slugOf(d);
  const dir = syncCfg.mode === "github" ? cleanVaultDir(syncCfg.ghDir) : "";
  if (d.vault && d.vault.path && d.vault.cat === cat && d.vault.slug === slug && (d.vault.dir || "") === dir) {
    return d.vault.path;
  }
  const rel = (/^(books|curator|posts)(\/|$)/.test(cat) ? cat : "posts/" + cat) + "/" + slug + ".md";
  return (dir ? dir + "/" : "") + rel;
}

function conflictCopyPath(targetPath, localSha) {
  const prefix = syncCfg.mode === "github" ? cleanVaultDir(syncCfg.ghDir) : "";
  const rel = prefix && targetPath.indexOf(prefix + "/") === 0 ? targetPath.slice(prefix.length + 1) : targetPath;
  const stem = cleanSlug(rel.replace(/\.md$/i, "").split("/").pop()) || "note";
  const outRel = "conflicts/" + stem + "--conflict-" + String(localSha).slice(0, 7) + ".md";
  return (prefix ? prefix + "/" : "") + outRel;
}

function persistVaultMetaQuiet(draftId, updater) {
  const target = state.cur && state.cur.id === draftId ? state.cur : loadDraft(draftId);
  if (!target) return null;
  updater(target);
  try { store.set("d." + target.id, target); } catch (e) { /* ignore */ }
  return target;
}

export function renderMoreSummary() {
  const t = tok.get();
  const staged = stagedDrafts().length;
  const parts = [];
  if (hubConfigured(syncCfg)) parts.push("Hub");
  if (ghVaultConfigured(syncCfg)) parts.push("Vault");
  if (isPubEnabled() && t && !tokState.bad) parts.push("博客 PR");
  const mc = $("#more-conn-s");
  if (mc) {
    if (syncRT.conflict) mc.textContent = "有冲突";
    else if (parts.length) mc.textContent = parts.join(" · ");
    else if (t && tokState.bad) mc.textContent = "令牌不可用";
    else if (syncCfg.mode !== "off") mc.textContent = "待配置";
    else mc.textContent = "未配置";
  }

  const dPubBadge = $("#d-pub-badge");
  if (dPubBadge) dPubBadge.textContent = staged ? staged + " 篇" : "";
  const ctaDot = $("#cta-dot");
  if (ctaDot) ctaDot.hidden = !(staged > 0 || queueKeys().length > 0);
  const ctaLabel = $("#cta-label");
  if (ctaLabel) ctaLabel.textContent = staged ? "交付 (" + staged + ")" : "导出";
}

export function renderSyncControls() {
  const ready = syncConfigured();
  const qn = queueKeys().length;
  const hasErr = !!(syncRT.conflict || syncRT.lastErr);
  const pubReady = isPubEnabled() && !!tok.get() && !tokState.bad;
  const pillBtn = $("#status-pill");
  if (pillBtn) pillBtn.classList.toggle("is-connected", ready || pubReady);

  const pill = $("#sync-pill");
  if (pill) {
    pill.hidden = syncCfg.mode === "off" && !qn && !hasErr;
    pill.classList.remove("is-ok", "is-sync", "is-pending", "is-err");
    if (syncRT.busy) { pill.classList.add("is-sync"); pill.innerHTML = "<i></i><span id=\"sync-pill-t\">同步中…</span>"; }
    else if (syncRT.conflict) { pill.classList.add("is-err"); pill.innerHTML = "<i></i><span id=\"sync-pill-t\">冲突</span>"; }
    else if (syncRT.lastErr && qn) { pill.classList.add("is-err"); pill.innerHTML = "<i></i><span id=\"sync-pill-t\">重试 " + qn + "</span>"; }
    else if (qn) { pill.classList.add("is-pending"); pill.innerHTML = "<i></i><span id=\"sync-pill-t\">待传 " + qn + "</span>"; }
    else if (ready && syncRT.lastErr) { pill.classList.add("is-err"); pill.innerHTML = "<i></i><span id=\"sync-pill-t\">异常</span>"; }
    else if (ready) { pill.classList.add("is-ok"); pill.innerHTML = "<i></i><span id=\"sync-pill-t\">" + (syncCfg.mode === "cloud" ? "Hub" : "Vault") + "</span>"; }
    else { pill.innerHTML = "<i></i><span id=\"sync-pill-t\">未连</span>"; }
  }

  const exRow = $("#sync-ex-row");
  const exBtn = $("#btn-sync-now");
  if (exRow && exBtn) {
    exRow.classList.toggle("is-set", ready && !hasErr);
    exRow.classList.toggle("is-bad", hasErr);
    $("#sync-ex-t").innerHTML = syncCfg.mode === "off"
      ? "同步：<b>未启用</b>"
      : (syncCfg.mode === "cloud" ? "Pinotes Hub：<b>" + esc(syncCfg.cloudUrl || "/") + "</b>" : "GitHub Vault：<b>" + esc(syncCfg.ghRepo || "未填") + "</b>") +
        (ready ? "" : " · 未就绪") + (qn ? " · 待传 " + qn : "");
    exBtn.disabled = !ready || syncRT.busy;
    $("#sync-now-sub").textContent = state.cur ? vaultPathOf(state.cur) : "未启用";
    $("#sync-now-b").textContent = syncRT.busy ? "…" : !ready ? "OFF" : "SYNC";
  }

  renderExportConnectors();
  renderMoreSummary();
}

export function renderExportConnectors() {
  const isVaultSpace = document.documentElement.classList.contains("is-vault");
  const vNote = $("#deliver-vault-note");
  const syncBox = $("#deliver-sync-box");
  const blogBox = $("#deliver-blog-box");
  const emptyConn = $("#deliver-empty-conn");
  if (!syncBox || !blogBox || !emptyConn) return;

  if (isVaultSpace) {
    if (vNote) vNote.hidden = false;
    syncBox.hidden = true;
    blogBox.hidden = true;
    emptyConn.hidden = true;
    return;
  }

  if (vNote) vNote.hidden = true;
  const showSync = syncCfg.mode !== "off";
  const showBlog = isPubEnabled();
  syncBox.hidden = !showSync;
  blogBox.hidden = !showBlog;

  const hasPat = !!tok.get() && !tokState.bad;
  emptyConn.hidden = showSync || hasPat;

  const cur = state.cur;
  const curStage = $("#deliver-cur-stage");
  const curHint = $("#deliver-cur-hint");
  if (curStage && cur) curStage.checked = !!cur.blogPublish;
  if (curHint && cur) {
    curHint.textContent = cur.blogPublish ? "已加入待发清单" : "默认不发布到博客";
  }

  const staged = stagedDrafts();
  const pubBadge = $("#deliver-pub-badge");
  if (pubBadge) {
    pubBadge.textContent = staged.length + " 篇 ›";
    pubBadge.classList.toggle("hl", staged.length > 0);
  }
  const pubSub = $("#deliver-pub-sub");
  if (pubSub) {
    pubSub.textContent = hasPat ? (repoSlugOf(GH) + "@" + GH.base) : "未配置 GitHub 令牌";
  }
}

export function renderTokenSection() {
  const t = tok.get();
  const w = tok.where();
  const st = $("#tok-state");
  const wh = $("#tok-where");
  if (st) st.innerHTML = t ? "<b>" + esc(maskToken(t)) + "</b>" : "未设置";
  if (wh) {
    wh.textContent = !t
      ? "用于 GitHub Vault 与博客 PR"
      : (w === "local" ? "本设备记住" : "仅本次会话") +
        (tokState.bad ? " · 不可用" : tokState.ok ? " · 已验证" : "");
  }
  const rem = $("#tok-remember");
  if (rem) rem.checked = w === "local";
  const tin = $("#tok-in");
  if (tin) tin.value = "";
}

function tokMsg(kind, html) {
  const el = $("#tok-msg");
  if (el) el.innerHTML = html ? '<p class="note ' + kind + '">' + html + "</p>" : "";
}

function renderSyncMsg(kind, html) {
  const box = $("#sync-msg");
  if (!box) return;
  box.innerHTML = html ? '<p class="note' + (kind === "ok" ? " ok" : kind === "bad" ? " bad" : "") + '">' + html + "</p>" : "";
}

function renderSyncConflictMsg(cf) {
  if (!cf) return;
  renderSyncMsg(
    "bad",
    "检测到远端并发修改（<code>" + esc(cf.path) + "</code>）：为防覆盖双方内容，本机稿件已保存冲突副本 <code>" +
    esc(cf.savedAs) + '</code>。<br><button type="button" id="btn-sync-use-remote" style="margin-top:6px;margin-right:8px;padding:4px 8px;border:1.5px solid var(--ink);background:var(--paper);font:700 11px var(--mono)">用远端刷新当前</button>' +
    '<button type="button" id="btn-sync-force-push" style="margin-top:6px;padding:4px 8px;border:1.5px solid var(--ink);background:var(--accent);color:#fff;font:700 11px var(--mono)">用本机覆盖远端</button>'
  );
}

export function renderConnectorsSheet() {
  renderTokenSection();

  const hubActive = syncCfg.mode === "cloud";
  const ghvActive = syncCfg.mode === "github";
  const ghprActive = isPubEnabled();
  const qn = queueKeys().length;

  const hubOnEl = $("#conn-hub-on");
  const ghvOnEl = $("#conn-ghv-on");
  const ghprOnEl = $("#conn-ghpr-on");
  if (hubOnEl) hubOnEl.checked = hubActive;
  if (ghvOnEl) ghvOnEl.checked = ghvActive;
  if (ghprOnEl) ghprOnEl.checked = ghprActive;

  $("#sync-cloud-url").value = syncCfg.cloudUrl || "";
  $("#sync-cloud-tok").value = "";
  $("#sync-cloud-tok").placeholder = cloudTok.get() ? "已保存（" + maskToken(cloudTok.get()) + "），留空保持不变" : "粘贴 PINOTES_SYNC_TOKEN";
  $("#sync-remember").checked = cloudTok.where() !== "session";

  $("#sync-gh-repo").value = syncCfg.ghRepo || "";
  $("#sync-gh-branch").value = syncCfg.ghBranch || "main";
  $("#sync-gh-dir").value = syncCfg.ghDir || "";

  $("#pub-gh-repo").value = syncCfg.pubRepo || (GH_DEFAULT.owner + "/" + GH_DEFAULT.repo);
  $("#pub-gh-base").value = syncCfg.pubBase || GH_DEFAULT.base;
  $("#sync-auto").checked = syncCfg.auto !== false;

  const hubReady = hubConfigured(syncCfg);
  const hubCard = $("#card-conn-hub");
  const hubBadge = $("#conn-hub-badge");
  const hubSub = $("#conn-hub-sub");
  if (hubCard) {
    hubCard.classList.toggle("is-on", hubReady);
    hubCard.classList.toggle("is-bad", hubActive && !!syncRT.lastErr);
    if (hubActive) hubCard.open = true;
  }
  if (hubBadge) {
    hubBadge.textContent = hubReady ? (qn ? "Q:" + qn : "ON") : hubActive ? "WAIT" : "OFF";
    hubBadge.className = "badge" + (hubReady ? " ok" : "");
  }
  if (hubSub) {
    hubSub.textContent = hubActive
      ? (hubReady ? ((syncCfg.cloudUrl || "/") + (syncRT.lastOkAt ? " · " + relTime(syncRT.lastOkAt) : "")) : "待填地址与 Token")
      : "云端笔记同步";
  }

  const ghvReady = ghVaultConfigured(syncCfg);
  const ghvCard = $("#card-conn-ghv");
  const ghvBadge = $("#conn-ghv-badge");
  const ghvSub = $("#conn-ghv-sub");
  if (ghvCard) {
    ghvCard.classList.toggle("is-on", ghvReady);
    ghvCard.classList.toggle("is-bad", ghvActive && (!!tokState.bad || !!syncRT.lastErr));
    if (ghvActive) ghvCard.open = true;
  }
  if (ghvBadge) {
    ghvBadge.textContent = ghvReady ? (qn ? "Q:" + qn : "ON") : ghvActive ? "WAIT" : "OFF";
    ghvBadge.className = "badge" + (ghvReady ? " ok" : "");
  }
  if (ghvSub) {
    ghvSub.textContent = ghvActive
      ? (ghvReady ? (syncCfg.ghRepo + "@" + (syncCfg.ghBranch || "main")) : "待填仓库与令牌")
      : "直写仓库分支";
  }

  const ghprReady = ghprActive && !!tok.get() && !tokState.bad;
  const ghprCard = $("#card-conn-ghpr");
  const ghprBadge = $("#conn-ghpr-badge");
  const ghprSub = $("#conn-ghpr-sub");
  if (ghprCard) {
    ghprCard.classList.toggle("is-on", ghprReady);
    ghprCard.classList.toggle("is-bad", ghprActive && !!tokState.bad);
  }
  if (ghprBadge) {
    ghprBadge.textContent = !ghprActive ? "OFF" : ghprReady ? "ON" : "LOCKED";
    ghprBadge.className = "badge" + (ghprReady ? " ok" : "");
  }
  if (ghprSub) {
    ghprSub.textContent = ghprActive ? (repoSlugOf(GH) + "@" + GH.base) : "已关闭";
  }

  if (syncRT.conflict) renderSyncConflictMsg(syncRT.conflict);
  else if (syncRT.lastErr) renderSyncMsg("bad", esc(syncRT.lastErr));
  renderSyncControls();
}

function readConnectorsInputs() {
  const hubOn = $("#conn-hub-on").checked;
  const ghvOn = $("#conn-ghv-on").checked;
  syncCfg.mode = hubOn ? "cloud" : ghvOn ? "github" : "off";
  syncCfg.cloudUrl = $("#sync-cloud-url").value.trim().replace(/\/+$/, "");
  syncCfg.ghRepo = $("#sync-gh-repo").value.trim();
  syncCfg.ghBranch = $("#sync-gh-branch").value.trim() || "main";
  syncCfg.ghDir = cleanVaultDir($("#sync-gh-dir").value);
  syncCfg.pubEnabled = $("#conn-ghpr-on").checked;
  syncCfg.pubRepo = $("#pub-gh-repo").value.trim() || (GH_DEFAULT.owner + "/" + GH_DEFAULT.repo);
  syncCfg.pubBase = $("#pub-gh-base").value.trim() || GH_DEFAULT.base;
  syncCfg.auto = $("#sync-auto").checked;

  const typedTok = $("#sync-cloud-tok").value.trim();
  if (typedTok) cloudTok.set(typedTok, $("#sync-remember").checked);
  else if (cloudTok.get()) cloudTok.set(cloudTok.get(), $("#sync-remember").checked);
  saveSyncCfg();
}

async function syncUploadAssets(d, cfg) {
  const pics = assetsForDraft(d);
  if (!pics.length) return;
  if (cfg.mode === "cloud") return hubUploadAssets(cfg.cloudUrl, pics, syncRT);
  return ghVaultUploadAssets(cfg.ghRepo, cfg.ghBranch, cfg.ghDir, pics);
}

async function syncOneEntry(entry, opts) {
  opts = opts || {};
  const cfg = Object.assign({}, syncCfg);
  if (!syncConfigured(cfg)) return { ok: false, reason: "unconfigured" };
  const d = state.cur && state.cur.id === entry.id ? state.cur : loadDraft(entry.id);
  if (!d || isBlank(d)) { delete syncQueue[entry.id]; saveSyncQueue(); return { ok: true, skipped: "blank" }; }
  const targetPath = vaultPathOf(d);
  const snapCat = catOf(d);
  const snapSlug = slugOf(d);
  const curDir = cfg.mode === "github" ? cleanVaultDir(cfg.ghDir) : "";
  const content = buildFile(d);
  const localSha = await gitBlobSha1(content);
  const hasSameTarget = d.vault && d.vault.path === targetPath && d.vault.mode === cfg.mode;
  if (!opts.forceOverwrite && hasSameTarget && d.vault.sha === localSha && !entry.prevPath) {
    delete syncQueue[entry.id];
    saveSyncQueue();
    return { ok: true, unchanged: true, sha: localSha, path: targetPath };
  }

  await syncUploadAssets(d, cfg);
  const baseSha = opts.forceOverwrite && d.vault && d.vault.conflict ? d.vault.conflict.remoteSha : (hasSameTarget && d.vault.sha ? d.vault.sha : "");
  const cPath = conflictCopyPath(targetPath, localSha);
  const pushOpts = {
    targetPath: targetPath,
    content: content,
    localSha: localSha,
    baseSha: baseSha,
    forceOverwrite: !!opts.forceOverwrite,
    conflictCopyPath: cPath,
    alreadySavedConflict: !!(d.vault && d.vault.conflict && d.vault.conflict.localSha === localSha),
    prevPath: entry.prevPath,
    prevSha: entry.prevSha,
    syncRT: syncRT,
  };

  const out = cfg.mode === "cloud"
    ? await hubPushFile(cfg.cloudUrl, pushOpts)
    : await ghVaultPushFile(cfg.ghRepo, cfg.ghBranch, pushOpts);

  if (out.conflict) {
    const cf = out.conflict;
    syncRT.conflict = cf;
    syncRT.lastErr = "检测到同步冲突，已保存副本 " + cf.savedAs;
    persistVaultMetaQuiet(entry.id, function (live) {
      live.vault = { path: targetPath, sha: cf.remoteSha || baseSha, cat: snapCat, slug: snapSlug, mode: cfg.mode, dir: curDir, syncedAt: Date.now(), conflict: cf };
    });
    delete syncQueue[entry.id];
    saveSyncQueue();
    return { ok: false, reason: "conflict", conflict: cf };
  }

  const remoteSha = out.sha || localSha;
  syncRT.conflict = null;
  syncRT.lastErr = "";
  syncRT.lastOkAt = Date.now();
  let movedInFlight = false;
  persistVaultMetaQuiet(entry.id, function (live) {
    movedInFlight = buildFile(live) !== content || vaultPathOf(live) !== targetPath;
    live.vault = { path: targetPath, sha: remoteSha, cat: snapCat, slug: snapSlug, mode: cfg.mode, dir: curDir, syncedAt: Date.now(), conflict: null };
  });
  if (!movedInFlight) delete syncQueue[entry.id];
  else { syncQueue[entry.id].prevPath = ""; syncQueue[entry.id].prevSha = ""; syncQueue[entry.id].tries = 0; syncQueue[entry.id].nextAt = 0; }
  saveSyncQueue();
  return { ok: true, path: targetPath, sha: remoteSha };
}

function scheduleBackoff() {
  clearTimeout(syncRT.backoffTimer);
  let soonest = Infinity;
  queueKeys().forEach(function (k) { const n = syncQueue[k].nextAt || 0; if (n < soonest) soonest = n; });
  if (!isFinite(soonest)) return;
  syncRT.backoffTimer = setTimeout(function () { syncFlush(); }, Math.max(500, soonest - Date.now()));
}

export async function syncFlush(opts) {
  opts = opts || {};
  if (!syncConfigured()) { renderSyncControls(); return { ok: false, reason: "unconfigured" }; }
  if (syncRT.busy) { syncRT.pending = true; return syncRT.flushPromise; }
  syncRT.busy = true;
  syncRT.pending = false;
  renderSyncControls();
  const results = [];
  syncRT.flushPromise = (async function () {
    try {
      const ids = queueKeys();
      const now = Date.now();
      for (let i = 0; i < ids.length; i++) {
        const ent = syncQueue[ids[i]];
        if (!ent) continue;
        if (!opts.force && ent.nextAt && ent.nextAt > now) continue;
        try {
          results.push(await syncOneEntry(ent, opts));
        } catch (e) {
          const st = (e && e.status) || 0;
          if (st === 401 || st === 403 || st === 404) {
            syncRT.lastErr = "同步鉴权或目标不可用（HTTP " + st + "）：" + (e.message || "");
            break;
          }
          ent.tries = (ent.tries || 0) + 1;
          const wait = Math.min(60000, 1500 * Math.pow(2, Math.min(ent.tries - 1, 6)));
          ent.nextAt = Date.now() + wait;
          syncRT.lastErr = st ? "同步失败（HTTP " + st + "），稍后自动重试" : "网络不可用，已存入离线待发队列";
          saveSyncQueue();
          scheduleBackoff();
        }
      }
      return { ok: !syncRT.lastErr && !syncRT.conflict, results: results };
    } finally {
      syncRT.busy = false;
      syncRT.flushPromise = null;
      renderSyncControls();
      const connSheet = $("#sheet-connectors");
      if (connSheet && connSheet.classList.contains("is-open")) renderConnectorsSheet();
      if (syncRT.pending && navigator.onLine !== false) setTimeout(function () { syncFlush(); }, 80);
    }
  })();
  return syncRT.flushPromise;
}

export function syncEnqueue(d, opts) {
  opts = opts || {};
  if (!d || isBlank(d) || document.documentElement.classList.contains("is-vault")) return false;
  if (!syncConfigured()) return false;
  const target = vaultPathOf(d);
  const prev = syncQueue[d.id] || {};
  const movedPath = prev.prevPath || (d.vault && d.vault.path && d.vault.path !== target ? d.vault.path : "");
  const movedSha = prev.prevSha || (movedPath && d.vault ? d.vault.sha : "");
  syncQueue[d.id] = { id: d.id, tries: 0, nextAt: 0, queuedAt: Date.now(), prevPath: movedPath, prevSha: movedSha };
  saveSyncQueue();
  renderSyncControls();
  clearTimeout(syncRT.timer);
  if (opts.immediate) syncFlush({ force: true, forceOverwrite: !!opts.forceOverwrite });
  else syncRT.timer = setTimeout(function () { syncFlush(); }, 1200);
  return true;
}

export function syncScheduleDraft(d) {
  if (!syncConfigured() || syncCfg.auto === false) { renderSyncControls(); return; }
  syncEnqueue(d, { immediate: false });
}

export function syncDropDraft(id) {
  if (syncQueue[id]) {
    delete syncQueue[id];
    saveSyncQueue();
    renderSyncControls();
  }
}

export function fromVaultRemote(text, relPath, sha, modeOverride) {
  text = String(text || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const cleanRel = normVaultPath(relPath) || relPath;
  const parts = cleanRel.split("/");
  const name = parts.pop();
  const d = parseFile(text, name);
  const useMode = modeOverride || (syncCfg.mode === "off" ? "cloud" : syncCfg.mode);
  const prefix = useMode === "github" ? cleanVaultDir(syncCfg.ghDir) : "";
  let dir = parts.join("/");
  if (prefix && (dir === prefix || dir.indexOf(prefix + "/") === 0)) dir = dir.slice(prefix.length).replace(/^\/+/, "");
  d.category = dir ? dir.replace(/^posts\//, "") : "toy";
  if (name === "nav.md" && !d.title) d.title = "导航索引";
  d.blogPublish = false;
  d.vault = {
    path: cleanRel,
    sha: sha,
    cat: catOf(d),
    slug: slugOf(d),
    mode: useMode,
    dir: prefix,
    syncedAt: Date.now(),
    conflict: null,
  };
  return d;
}

export async function loadVaultPath(rawPath, modeOverride) {
  const path = normVaultPath(rawPath);
  if (!path) return { ok: false, reason: "invalid" };
  const useMode = modeOverride || (syncCfg.mode === "github" ? "github" : (syncCfg.mode === "cloud" || resolveCloudBase(syncCfg.cloudUrl)) ? "cloud" : "github");
  try {
    let got;
    if (useMode === "cloud") {
      got = await hubPullFile(syncCfg.cloudUrl, path, !syncConfigured(syncCfg));
    } else {
      got = await ghVaultPullFile(syncCfg.ghRepo, syncCfg.ghBranch, path);
    }
    const content = got.content || "";
    const sha = got.sha || "";
    const existing = allLiveDrafts().filter(function (x) { return x.vault && x.vault.path === path; })[0];
    if (existing) {
      if (existing.vault.sha === sha) {
        _regHooks.openDraft(existing, true);
        _regHooks.setView("write");
        _regHooks.hideSheet(false);
        toast("已打开「" + path + "」");
        return { ok: true, id: existing.id, path: path };
      }
      if (existing.updated <= (existing.vault.syncedAt || 0)) {
        const refreshed = fromVaultRemote(content, path, sha, useMode);
        refreshed.id = existing.id;
        refreshed.created = existing.created;
        refreshed.blogPublish = false;
        _regHooks.openDraft(refreshed, true);
        store.set("d." + refreshed.id, refreshed);
        _regHooks.setView("write");
        _regHooks.hideSheet(false);
        toast("已刷新远端最新版本");
        return { ok: true, id: refreshed.id, path: path };
      }
    }
    const loaded = fromVaultRemote(content, path, sha, useMode);
    _regHooks.openDraft(loaded, true);
    store.set("d." + loaded.id, loaded);
    if (state.index.ids.indexOf(loaded.id) < 0) {
      state.index.ids.push(loaded.id);
      state.index.active = loaded.id;
      writeIndex();
    }
    const dn = $("#draft-n");
    if (dn) dn.textContent = state.index.ids.length;
    _regHooks.setView("write");
    _regHooks.hideSheet(false);
    toast("已从远端笔记库载入 " + path);
    return { ok: true, id: loaded.id, path: path };
  } catch (e) {
    toast("载入失败：" + (e && e.message || e));
    return { ok: false, reason: "error", status: e && e.status };
  }
}

function renderRemoteVaultList() {
  const box = $("#rm-vault-list");
  if (!box) return;
  const q = (($("#rm-vault-q") && $("#rm-vault-q").value) || "").trim().toLowerCase();
  const list = _rmVaultItems.filter(function (it) {
    return !q || (it.title + "\n" + it.path).toLowerCase().indexOf(q) >= 0;
  });
  box.innerHTML = list.length
    ? list.map(function (it) {
      return '<button class="sync-ritem" type="button" data-sync-open="' + esc(it.path) + '">' +
        '<span class="t">' + esc(it.title) + "</span><small>" + esc(it.path) + "</small></button>";
    }).join("")
    : '<p class="hint">' + (_rmVaultItems.length ? "没有匹配「" + esc(q) + "」的笔记。" : "远端笔记库还是空的。") + "</p>";
}

function setRemoteVaultMsg(kind, html) {
  const box = $("#rm-vault-msg");
  if (box) box.innerHTML = html ? '<p class="note' + (kind === "ok" ? " ok" : kind === "bad" ? " bad" : "") + '">' + html + "</p>" : "";
}

export async function syncPullList(sourceMode) {
  const mode = sourceMode || (syncCfg.mode === "github" ? "github" : "cloud");
  const isRemoteOpen = $("#sheet-remote") && $("#sheet-remote").classList.contains("is-open");
  if (mode === "cloud" && !hubConfigured(syncCfg)) {
    const err = "请先在「连接器」启用并配置 Pinotes Cloud Hub。";
    if (isRemoteOpen) setRemoteVaultMsg("bad", err);
    else renderSyncMsg("bad", err);
    if ($("#rm-vault-list")) $("#rm-vault-list").innerHTML = "";
    return [];
  }
  if (mode === "github" && !ghVaultConfigured(syncCfg)) {
    const err = "请先在「连接器」启用并配置 GitHub Vault 与 PAT。";
    if (isRemoteOpen) setRemoteVaultMsg("bad", err);
    else renderSyncMsg("bad", err);
    if ($("#rm-vault-list")) $("#rm-vault-list").innerHTML = "";
    return [];
  }
  const vList = $("#rm-vault-list");
  if (vList) vList.innerHTML = '<p class="hint">读取远端目录…</p>';
  setRemoteVaultMsg("", "");
  try {
    let items = [];
    if (mode === "cloud") {
      const tr = await hubPullTree(syncCfg.cloudUrl);
      syncRT.remoteAssets = tr.assetMap;
      items = tr.mdItems;
    } else {
      items = await ghVaultPullTree(syncCfg.ghRepo, syncCfg.ghBranch, syncCfg.ghDir);
    }
    items.sort(function (a, b) { return a.path.localeCompare(b.path); });
    _rmVaultItems = items;
    renderRemoteVaultList();
    setRemoteVaultMsg("", "");
    return items;
  } catch (e) {
    _rmVaultItems = [];
    if (vList) vList.innerHTML = "";
    const msg = "拉取失败：" + esc((e && e.message) || e);
    if (isRemoteOpen) setRemoteVaultMsg("bad", msg);
    else renderSyncMsg("bad", msg);
    return [];
  }
}

export function setRemoteSource(src) {
  if (src !== "hub" && src !== "gh-vault" && src !== "gh-pr") src = "gh-pr";
  _rmSource = src;
  $$("#rm-source button[data-src]").forEach(function (b) {
    b.setAttribute("aria-pressed", String(b.dataset.src === src));
  });
  const vaultBox = $("#rm-vault-box");
  const blogBox = $("#rm-blog-box");
  if (vaultBox) vaultBox.hidden = src === "gh-pr";
  if (blogBox) blogBox.hidden = src !== "gh-pr";
  const hdr = $("#rm-hdr-src");
  if (hdr) {
    hdr.textContent = src === "hub" ? "Pinotes Hub" : src === "gh-vault" ? "GitHub Vault" : repoSlugOf(GH) + "@" + GH.base;
  }
  if (src === "gh-pr") {
    $("#rm-out").innerHTML = "";
    if (!$("#rm-in").value && state.cur && state.cur.src) $("#rm-in").value = state.cur.src.path;
    $("#rm-adv").open = false;
    if (pk.hold) pkIdle();
    else pkStart();
  } else {
    syncPullList(src === "hub" ? "cloud" : "github");
  }
}

export function prepareRemoteSheet(preferredSrc) {
  if (preferredSrc) _rmSource = preferredSrc;
  else if (pk.hold) _rmSource = "gh-pr";
  setRemoteSource(_rmSource);
}

export function initConnectors() {
  syncCfg = loadSyncCfg();
  syncQueue = store.get("syncQueue") || {};
  setGhTarget(syncCfg.pubRepo, syncCfg.pubBase);
  renderSyncControls();
}

export function bindConnectors() {
  /* PAT pool */
  $("#btn-tok-save").addEventListener("click", async function () {
    const v = $("#tok-in").value.trim();
    const old = tok.get();
    if (!v && !old) { tokMsg("bad", "先把令牌粘贴到输入框。"); return; }
    if (v && (/\s/.test(v) || v.length < 20)) { tokMsg("bad", "这看起来不是完整的令牌，请重新复制。"); return; }
    try { tok.set(v || old, $("#tok-remember").checked); } catch (e) { tokMsg("bad", "浏览器禁止本地存储，无法保存令牌。"); return; }
    tokState.bad = "";
    tokState.ok = false;
    clearPkTree();
    invalidateBaselineCache();
    renderConnectorsSheet();
    renderPublish();
    tokMsg("", "验证中…");
    const fine = /^github_pat_/.test(v || old);
    const verifyRepo = isPubEnabled() ? repoSlugOf(GH) : (syncCfg.ghRepo || repoSlugOf(GH));
    try {
      const repo = await ghReq("GET", "/repos/" + verifyRepo);
      if (repo && repo.permissions && repo.permissions.push === false) {
        const np = new GhError(403, "no push");
        np.code = "nopush";
        throw np;
      }
      tokState.ok = true;
      tokMsg(
        "ok",
        "已验证：" + esc(verifyRepo) +
        (fine ? "" : "<br>建议使用只授权目标仓库的 fine-grained token。")
      );
    } catch (e) {
      if (e.status === 0) tokMsg("", "已保存，离线时将在操作中验证。");
      else if (isTokenProblem(e)) { tokState.bad = ghMsg(e, verifyRepo); tokMsg("bad", esc(tokState.bad)); }
      else tokMsg("bad", "验证失败：" + esc(ghMsg(e, verifyRepo)));
    }
    renderConnectorsSheet();
    renderPublish();
    if (tokState.ok && remote.pending) loadRemote(remote.path, { picked: remote.picked });
    else if (tokState.ok && pk.pending) _regHooks.showSheet("remote");
  });

  $("#btn-tok-clear").addEventListener("click", function () {
    tok.clear();
    tokState.bad = "";
    tokState.ok = false;
    clearPkTree();
    invalidateBaselineCache();
    renderConnectorsSheet();
    renderPublish();
    tokMsg("ok", "已从本设备清除令牌。");
  });

  $("#tok-in").addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); $("#btn-tok-save").click(); }
  });

  /* Mutually exclusive Vault channel toggles + Blog PR toggle */
  $("#conn-hub-on").addEventListener("change", function () {
    if (this.checked) {
      $("#conn-ghv-on").checked = false;
      syncCfg.mode = "cloud";
    } else {
      syncCfg.mode = $("#conn-ghv-on").checked ? "github" : "off";
    }
    saveSyncCfg();
    renderConnectorsSheet();
  });

  $("#conn-ghv-on").addEventListener("change", function () {
    if (this.checked) {
      $("#conn-hub-on").checked = false;
      syncCfg.mode = "github";
    } else {
      syncCfg.mode = $("#conn-hub-on").checked ? "cloud" : "off";
    }
    saveSyncCfg();
    renderConnectorsSheet();
  });

  $("#conn-ghpr-on").addEventListener("change", function () {
    syncCfg.pubEnabled = this.checked;
    saveSyncCfg();
    renderConnectorsSheet();
    renderPublish();
  });

  $("#sync-auto").addEventListener("change", function () {
    syncCfg.auto = this.checked;
    saveSyncCfg();
    renderSyncControls();
  });

  /* Save & test Pinotes Hub */
  $("#btn-sync-save").addEventListener("click", async function () {
    readConnectorsInputs();
    renderConnectorsSheet();
    if (syncCfg.mode === "off") { syncRT.lastErr = ""; syncRT.conflict = null; renderSyncMsg("ok", "已关闭 Vault 同步。"); return; }
    if (syncCfg.mode === "github") {
      $("#btn-ghv-save").click();
      return;
    }
    if (!resolveCloudBase(syncCfg.cloudUrl) || !cloudTok.get()) {
      renderSyncMsg("bad", "请填写 Hub 地址与 Sync Token。");
      return;
    }
    try {
      const ping = await hubPing(syncCfg.cloudUrl);
      syncRT.lastErr = "";
      syncRT.lastOkAt = Date.now();
      renderConnectorsSheet();
      renderSyncMsg("ok", "已连接（HEAD <code>" + esc((ping && ping.head) || "-") + "</code>）。");
      syncFlush({ force: true });
    } catch (e) {
      syncRT.lastErr = (e && e.message) || "连接失败";
      renderConnectorsSheet();
      renderSyncMsg("bad", "连接失败：" + esc(syncRT.lastErr));
    }
  });

  /* Save & test GitHub Direct Vault */
  $("#btn-ghv-save").addEventListener("click", async function () {
    $("#conn-ghv-on").checked = true;
    $("#conn-hub-on").checked = false;
    readConnectorsInputs();
    renderConnectorsSheet();
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(syncCfg.ghRepo)) {
      renderSyncMsg("bad", "请填写 owner/repo 格式仓库。");
      return;
    }
    if (!tok.get() || tokState.bad) {
      renderSyncMsg("bad", "请先在上方配置可用 GitHub PAT。");
      return;
    }
    try {
      const meta = await ghVaultPing(syncCfg.ghRepo);
      syncRT.lastErr = "";
      syncRT.lastOkAt = Date.now();
      renderConnectorsSheet();
      renderSyncMsg("ok", "已连接：<code>" + esc((meta && meta.full_name) || syncCfg.ghRepo) + "</code>。");
      syncFlush({ force: true });
    } catch (e) {
      syncRT.lastErr = ghMsg(e, syncCfg.ghRepo);
      renderConnectorsSheet();
      renderSyncMsg("bad", "验证失败：" + esc(syncRT.lastErr));
    }
  });

  /* Save Blog PR target */
  $("#btn-ghpr-save").addEventListener("click", function () {
    readConnectorsInputs();
    clearPkTree();
    invalidateBaselineCache();
    renderConnectorsSheet();
    renderPublish();
    renderSyncMsg("ok", "已保存目标：<code>" + esc(repoSlugOf(GH) + "@" + GH.base) + "</code>。");
  });

  $("#btn-sync-pull").addEventListener("click", function () {
    readConnectorsInputs();
    _rmSource = syncCfg.mode === "github" ? "gh-vault" : "hub";
    _regHooks.showSheet("remote");
  });

  $("#btn-sync-flush").addEventListener("click", function () {
    saveNow();
    syncEnqueue(state.cur, { immediate: true });
  });

  $("#btn-sync-now").addEventListener("click", function () {
    saveNow();
    syncEnqueue(state.cur, { immediate: true });
    toast("正在同步 " + vaultPathOf(state.cur));
  });

  $("#btn-sync-clear").addEventListener("click", function () {
    cloudTok.clear();
    syncCfg = Object.assign({}, SYNC_CFG_DEFAULT, {
      pubEnabled: syncCfg.pubEnabled,
      pubRepo: syncCfg.pubRepo,
      pubBase: syncCfg.pubBase,
    });
    saveSyncCfg();
    syncQueue = {};
    saveSyncQueue();
    syncRT.lastErr = "";
    syncRT.conflict = null;
    syncRT.remoteAssets = null;
    _rmVaultItems = [];
    if ($("#rm-vault-list")) $("#rm-vault-list").innerHTML = "";
    renderConnectorsSheet();
    renderSyncMsg("ok", "已清除这台设备上的 Vault 同步配置与 Sync Token。");
  });

  /* Deliver sheet blog staging switch */
  $("#deliver-cur-stage").addEventListener("change", function () {
    if (!state.cur) return;
    setDraftBlogPublish(state.cur, this.checked);
    renderExportConnectors();
    renderMoreSummary();
  });

  /* Unified Remote Source Switcher */
  $("#rm-source").addEventListener("click", function (e) {
    const b = e.target.closest("button[data-src]");
    if (b) setRemoteSource(b.dataset.src);
  });
  $("#btn-rm-vault-re").addEventListener("click", function () {
    syncPullList(_rmSource === "hub" ? "cloud" : "github");
  });
  $("#rm-vault-q").addEventListener("input", renderRemoteVaultList);
  $("#rm-vault-list").addEventListener("click", function (e) {
    const b = e.target.closest("[data-sync-open]");
    if (b) loadVaultPath(b.dataset.syncOpen, _rmSource === "hub" ? "cloud" : "github");
  });

  $("#sync-msg").addEventListener("click", function (e) {
    if (e.target.id === "btn-sync-use-remote" && syncRT.conflict) {
      loadVaultPath(syncRT.conflict.path);
      syncRT.conflict = null;
      syncRT.lastErr = "";
      renderConnectorsSheet();
    } else if (e.target.id === "btn-sync-force-push" && syncRT.conflict) {
      saveNow();
      syncEnqueue(state.cur, { immediate: true, forceOverwrite: true });
    }
  });

  window.addEventListener("online", function () {
    if (queueKeys().length) syncFlush({ force: true });
  });
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && queueKeys().length && navigator.onLine !== false) syncFlush();
  });
}

export function buildSyncApi() {
  return {
    config: function (next, tokenVal, remember) {
      if (next) {
        syncCfg = Object.assign({}, SYNC_CFG_DEFAULT, syncCfg, next);
        saveSyncCfg();
        if (typeof tokenVal === "string") cloudTok.set(tokenVal, remember !== false);
        renderSyncControls();
      }
      return Object.assign({}, syncCfg);
    },
    status: function () {
      return {
        mode: syncCfg.mode,
        configured: syncConfigured(),
        pubEnabled: isPubEnabled(),
        pubTarget: repoSlugOf(GH) + "@" + GH.base,
        busy: syncRT.busy,
        queueCount: queueKeys().length,
        queuedIds: queueKeys(),
        lastOkAt: syncRT.lastOkAt,
        lastErr: syncRT.lastErr,
        conflict: syncRT.conflict,
      };
    },
    now: function (opts) {
      saveNow();
      if (!syncEnqueue(state.cur, { immediate: true, forceOverwrite: !!(opts && opts.forceOverwrite) })) {
        return Promise.resolve({ ok: false, reason: "skipped" });
      }
      return syncRT.flushPromise || Promise.resolve({ ok: true });
    },
    flush: syncFlush,
    pull: function (srcMode) { return syncPullList(srcMode); },
    open: loadVaultPath,
    pathOf: vaultPathOf,
    blobSha: gitBlobSha1,
    effectiveView: function (d) { return effectiveView(d || state.cur); },
  };
}
