import { SITE, PK_ROOT, PK_SKIP } from "../constants.js";
import { $, esc, today, b64utf8, unb64utf8, blobB64, copyText, toast } from "../utils.js";
import { computeUnifiedDiff, renderUnifiedDiffHtml } from "../diff.js";
import {
  cleanSlug, slugOf, catOf, srcOf, pathOf, buildFile, parseFile, fmLines, fromRemote,
} from "../frontmatter.js";
import { firstHeading, proseCount } from "../markdown.js";
import {
  state, allLiveDrafts, stagedDrafts, loadDraft, persistDraft, saveNow, setDraftBlogPublish,
} from "../store.js";
import { assets, assetsForDraft } from "../images.js";
import {
  GH, repoSlugOf, tok, tokState, maskToken, GhError, repoApi, encPath, ghReq, ghMaybe, ghMsg, isTokenProblem,
} from "./credentials.js";

const PR_STEPS = ["验证令牌与仓库", "准备 write/ 分支", "上传图片", "写入文件", "打开 PR"];

let _pubBusy = false;
let _pubPending = null;
let _pubShowAll = false;
let _pubLockHtml = "";
let _baselineCache = Object.create(null);

export const remote = { path: "", pending: false, busy: false, cache: null, picked: false, keep: "" };
export const pk = { tree: null, levels: [], want: "", hold: false, pending: false, idle: false, busy: false, err: false, run: 0 };

let _prHooks = {
  isPubEnabled: function () { return true; },
  openDraft: function () {},
  showSheet: function () {},
  hideSheet: function () {},
  setView: function () {},
  renderMoreSummary: function () {},
  renderStageStatus: function () {},
  openConnectors: function () {},
};

export function registerPrHooks(hooks) {
  Object.assign(_prHooks, hooks || {});
}

export function initPrLockTemplate() {
  const lockEl = $("#pub-lock");
  if (lockEl && !_pubLockHtml) _pubLockHtml = lockEl.innerHTML;
}

export function invalidateBaselineCache() {
  _baselineCache = Object.create(null);
}

export function clearPkTree() {
  pk.tree = null;
}

async function uploadPlanAssets(planList, branch) {
  const seen = Object.create(null);
  let uploaded = 0;
  for (let p = 0; p < planList.length; p++) {
    const items = planList[p].assets || [];
    for (let i = 0; i < items.length; i++) {
      const rec = assets.refs[items[i].name];
      if (!rec || seen[rec.name]) continue;
      seen[rec.name] = 1;
      const path = "blogs/assets/" + rec.name;
      const content = await blobB64(rec.blob);
      const existing = await ghMaybe("GET", repoApi("/contents/" + encPath(path) + "?ref=" + encodeURIComponent(branch)));
      if (existing && existing.type && existing.type !== "file") throw new GhError(422, path + " 在仓库里不是文件");
      if (existing && String(existing.content || "").replace(/\s+/g, "") === content) continue;
      await ghReq("PUT", repoApi("/contents/" + encPath(path)), {
        message: "asset: " + (existing ? "更新" : "新增") + "图片 " + rec.name,
        content: content,
        branch: branch,
        sha: existing ? existing.sha : undefined,
      });
      uploaded++;
    }
  }
  return uploaded;
}

export function branchSlug(d) {
  const s = slugOf(d).normalize("NFKD").replace(/[^\w.-]+/g, "-").replace(/[._-]{2,}/g, "-")
    .toLowerCase().slice(0, 60).replace(/^[-.]+|[-.]+$/g, "").replace(/\.lock$/, "-lock");
  return s.length >= 3 ? s : "post-" + d.id.slice(-4);
}

export function publishPlan(d) {
  const path = pathOf(d);
  const errors = [];
  const warns = [];
  if (!/^blogs\/posts\/.+\.md$/.test(path) || path.split("/").some(function (s) { return !s || s[0] === "."; })) {
    errors.push("文件路径不安全：<code>" + esc(path) + "</code>。分类和文件名里不能有空段、<code>..</code> 或以点开头的名字。");
  }
  if (!d.body.trim()) errors.push("正文是空的，不能发布。");
  if (d.date && !/^\d{4}-\d\d-\d\d$/.test(d.date)) errors.push("日期格式应为 YYYY-MM-DD。");
  if (d.time && !/^\d\d:\d\d/.test(d.time)) errors.push("时间格式应为 HH:MM。");
  const extra = d.extra.split("\n").filter(function (l) { return l.trim(); });
  if (extra.some(function (l) { return /^---\s*$/.test(l); })) {
    errors.push("「其他 front matter」里不能有单独的 <code>---</code> 行，它会提前结束 front matter。");
  } else {
    const odd = extra.filter(function (l) { return !/^([A-Za-z_][\w-]*\s*:|\s+\S|-\s|#)/.test(l); });
    if (odd.length) errors.push("「其他 front matter」有无法识别的行：<code>" + esc(odd[0]) + "</code>");
  }
  const file = buildFile(d);
  const back = parseFile(file, slugOf(d) + ".md");
  if (back.title !== d.title.trim() || back.tags.join("\n") !== d.tags.join("\n") || back.draft !== d.draft) {
    errors.push("front matter 回读不一致，请检查标题或标签里的特殊字符。");
  }
  if (d.draft) warns.push("勾选了草稿（<code>draft: true</code>）：合并后这篇也不会进入构建。");
  if (d.hidden) warns.push("勾选了隐藏：合并后不会生成页面。");
  if (d.pub && d.pub.path && d.pub.path !== path) {
    warns.push("上次 PR 写入的是 <code>" + esc(d.pub.path) + "</code>，改位置后旧文件会留在那个分支，合并前请在 GitHub 上删掉。");
  }
  const src = srcOf(d);
  if (d.src && !src) {
    warns.push("这篇是从 <code>" + esc(d.src.path) + "</code> 载入的。改了分类或文件名后会新建文件，原文件不会被删除。");
  }
  return {
    id: d.id,
    path: path,
    file: file,
    src: !!src,
    branch: "write/" + (src ? src.day + "-edit-" : (d.date || today()) + "-") + branchSlug(d),
    title: d.title.trim() || firstHeading(d.body) || slugOf(d),
    errors: errors,
    warns: warns,
    assets: assetsForDraft(d).map(function (r) {
      return { name: r.name, w: r.w, h: r.h, bytes: r.bytes };
    }),
  };
}

export function prTitle(plan, update, count) {
  if (count && count > 1) return "批量更新文章（" + count + " 篇）：" + plan.title;
  return (update ? "更新文章：" : "新文章：") + plan.title;
}

export function prBody(plan, d, update, batchItems) {
  if (batchItems && batchItems.length > 1) {
    const lines = [
      "由 pilog 手机写作页（`apps/write/`）在作者设备上创建（经 Diff 二次确认后勾选提交）。**请审阅后手动合并**，页面不会自动合并。",
      "",
      "### 本次纳入发布清单的文章（" + batchItems.length + " 篇）",
    ];
    batchItems.forEach(function (it) {
      lines.push("- `" + it.plan.path + "` — " + it.plan.title + (it.onBase ? "（修改已有）" : "（新文章）"));
    });
    return lines.join("\n") + "\n";
  }
  const L = [
    "由 pilog 手机写作页（`apps/write/`）在作者设备上创建。**请审阅后手动合并**，页面不会自动合并。", "",
    "- 文件：`" + plan.path + "`" + (update ? "（修改已有文章）" : "（新文章）"),
    "- 分类：`posts/" + catOf(d) + "`",
    "- 日期：" + (d.date || today()) + (d.time ? " " + d.time.slice(0, 5) : ""),
    "- 标签：" + (d.tags.length ? d.tags.map(function (t) { return "`" + t.replace(/`/g, "'") + "`"; }).join(" ") : "无"),
    "- 字数：" + proseCount(d.body),
  ];
  if (plan.assets && plan.assets.length) {
    L.push("- 图片：" + plan.assets.map(function (a) { return "`blogs/assets/" + a.name + "`"; }).join("、"));
  }
  if (plan.src) L.push("- 来源：从 `" + GH.base + "` 载入原文后在写作页修改（载入时文件 blob `" + String(d.src.sha).slice(0, 7) + "`）");
  if (d.draft) L.push("", "> [!WARNING]", "> `draft: true`：合并后这篇也不会进入构建。");
  if (d.hidden) L.push("", "> [!NOTE]", "> `hidden: true`：合并后不会生成页面。");
  L.push("", "<details><summary>Front matter</summary>", "", "```yaml", "---", fmLines(d).join("\n"), "---", "```", "", "</details>", "");
  return L.join("\n");
}

function renderSteps(k, status) {
  const ol = $("#pub-steps");
  if (!ol) return;
  ol.hidden = k < 0;
  ol.innerHTML = PR_STEPS.map(function (s, i) {
    return '<li class="' + (i < k ? "is-ok" : i === k ? "is-" + status : "") + '">' + s + "</li>";
  }).join("");
}

function pubBox(kind, head, html) {
  const box = $("#pub-out");
  if (box) box.innerHTML = '<div class="pub-box is-' + kind + '"><div class="h">' + head + '</div><div class="b">' + html + "</div></div>";
}

function pubBtns(a, b) {
  return '<div class="two">' + [a, b].filter(Boolean).map(function (x) {
    return '<button class="pbtn block' + (x[2] ? " primary" : "") + '" type="button" data-pub="' + x[0] + '">' + x[1] + "</button>";
  }).join("") + "</div>";
}

function cacheKeyOf(path) {
  return repoSlugOf(GH) + "@" + GH.base + ":" + path;
}

async function fetchRemoteBaseline(path, forceRefresh) {
  const key = cacheKeyOf(path);
  if (!forceRefresh && _baselineCache[key]) return _baselineCache[key];
  const anon = !tok.get() || !!tokState.bad;
  try {
    const j = await ghReq("GET", repoApi("/contents/" + encPath(path) + "?ref=" + encodeURIComponent(GH.base)), null, anon);
    const res = {
      exists: !!(j && j.type === "file"),
      text: j && j.content ? unb64utf8(j.content) : "",
      sha: (j && j.sha) || "",
      source: "remote",
      err: "",
    };
    _baselineCache[key] = res;
    return res;
  } catch (e) {
    if (e && e.status === 404) {
      const missing = { exists: false, text: "", sha: "", source: "remote-404", err: "" };
      _baselineCache[key] = missing;
      return missing;
    }
    return {
      exists: false,
      text: "",
      sha: "",
      source: "offline",
      err: ghMsg(e, repoSlugOf(GH)),
    };
  }
}

function syncPublishButtonState(stagedCount, hasErrors, diffReady) {
  const t = tok.get();
  const enabled = _prHooks.isPubEnabled();
  const ready = !!t && !tokState.bad && enabled;
  const tokRow = $("#tok-row");
  if (tokRow) {
    tokRow.hidden = false;
    tokRow.classList.toggle("is-set", ready);
    tokRow.classList.toggle("is-bad", !!t && !!tokState.bad);
    $("#tok-row-t").innerHTML = !enabled
      ? "博客 PR：<b>已关闭</b>"
      : !t
        ? "令牌：<b>未设置</b>"
        : "令牌：<b>" + esc(maskToken(t)) + "</b> · " + (tokState.bad ? "不可用" : tok.where() === "local" ? "本设备记住" : "仅本次会话");
  }
  const lock = $("#pub-lock");
  if (lock) {
    lock.hidden = ready;
    lock.className = "note" + (tokState.bad ? " bad" : "");
    lock.innerHTML = tokState.bad
      ? esc(tokState.bad) + " 请在「连接器」重新设置。"
      : (_pubLockHtml || "请先在「连接器」配置 GitHub 令牌。");
  }

  const btn = $("#btn-publish");
  const canSubmit = ready && !_pubBusy && stagedCount > 0 && diffReady && !hasErrors;
  if (btn) {
    btn.disabled = !canSubmit;
    btn.classList.toggle("soon", !canSubmit);
    btn.classList.toggle("primary", canSubmit);
  }
  const badge = $("#pub-badge");
  if (badge) {
    badge.textContent = !ready ? "LOCKED" : _pubBusy ? "…" : stagedCount === 0 ? "待勾选" : !diffReady ? "核对中…" : hasErrors ? "FIX" : "PR (" + stagedCount + ")";
  }
  const sub = $("#pub-sub");
  if (sub) {
    const cur = state.cur;
    if (stagedCount === 1 && cur && cur.blogPublish && cur.pub && cur.pub.url) {
      sub.textContent = "更新 PR #" + cur.pub.number;
    } else {
      sub.textContent = repoSlugOf(GH) + "@" + GH.base;
    }
  }
  const hdrSub = $("#pub-hdr-sub");
  if (hdrSub) hdrSub.textContent = repoSlugOf(GH) + " → " + GH.base;
  _prHooks.renderMoreSummary();
}

export function renderPublish() {
  const staged = stagedDrafts();
  syncPublishButtonState(staged.length, false, false);
}

export async function preparePublishReview(opts) {
  opts = opts || {};
  const listEl = $("#pub-stage-list");
  const diffEl = $("#pub-diff-list");
  if (!listEl || !diffEl) return { staged: [], diffs: [] };

  const all = allLiveDrafts().filter(function (d) { return !d.archived && (!!d.blogPublish || d.body.trim() || d.title.trim()); });
  const staged = stagedDrafts();
  const stagedMap = Object.create(null);
  staged.forEach(function (d) { stagedMap[d.id] = 1; });

  const showBtn = $("#btn-pub-show-all");
  const showingAll = _pubShowAll || staged.length === 0;
  if (showBtn) {
    showBtn.hidden = all.length <= staged.length && staged.length > 0;
    showBtn.textContent = showingAll && staged.length > 0 ? "仅看已勾选 (" + staged.length + ")" : "全部稿件 (" + all.length + ")";
  }

  const visibleList = showingAll ? all : staged;
  const countEl = $("#pub-stage-count");
  if (countEl) countEl.textContent = staged.length + " / " + all.length;
  const targetEl = $("#pub-diff-target");
  if (targetEl) targetEl.textContent = repoSlugOf(GH) + "@" + GH.base;

  if (!visibleList.length) {
    listEl.innerHTML = '<p class="note">暂无可发布的本地稿件。</p>';
  } else {
    listEl.innerHTML = visibleList.map(function (d) {
      const checked = !!d.blogPublish;
      const t = d.title.trim() || firstHeading(d.body) || slugOf(d);
      const isCur = state.cur && state.cur.id === d.id;
      return '<label class="stage-item' + (checked ? " is-on" : "") + '">' +
        '<input type="checkbox" data-stage-id="' + esc(d.id) + '"' + (checked ? " checked" : "") + ">" +
        '<span class="st-info"><b>' + esc(t) + (isCur ? " · 当前" : "") + "</b>" +
        "<small>" + esc(pathOf(d)) + " · " + proseCount(d.body) + " 字" +
        (d.draft ? " · DRAFT" : "") + (d.vault ? " · Vault" : "") + "</small></span></label>";
    }).join("");
  }

  if (!staged.length) {
    diffEl.innerHTML = '<p class="hint" style="margin:6px 0 12px">勾选稿件后在此显示 Diff。</p>';
    const sumEl = $("#pub-summary");
    if (sumEl) sumEl.textContent = "";
    syncPublishButtonState(0, false, false);
    return { staged: [], diffs: [] };
  }

  diffEl.innerHTML = '<p class="hint" style="margin:6px 0 12px">正在读取远端基线…</p>';
  syncPublishButtonState(staged.length, false, false);

  let totalAdd = 0;
  let totalDel = 0;
  let anyError = false;
  const assetSet = Object.create(null);
  const items = [];

  for (let i = 0; i < staged.length; i++) {
    const d = staged[i];
    const plan = publishPlan(d);
    if (plan.errors.length) anyError = true;
    (plan.assets || []).forEach(function (a) { assetSet[a.name] = a; });
    const baseline = await fetchRemoteBaseline(plan.path, !!opts.forceRefresh);
    const diff = computeUnifiedDiff(baseline.exists ? baseline.text : "", plan.file, 3);
    totalAdd += diff.added;
    totalDel += diff.removed;
    items.push({ draft: d, plan: plan, baseline: baseline, diff: diff });
  }

  diffEl.innerHTML = items.map(function (it) {
    const plan = it.plan;
    const base = it.baseline;
    const diff = it.diff;
    let statusBadge = '<span class="badge hl">MOD</span>';
    if (base.source === "offline") statusBadge = '<span class="badge">OFFLINE</span>';
    else if (!base.exists || diff.status === "new") statusBadge = '<span class="badge ok">NEW</span>';
    else if (diff.status === "unchanged") statusBadge = '<span class="badge">SAME</span>';

    const notesHtml = plan.errors.map(function (e) { return '<p class="note bad">' + e + "</p>"; }).join("") +
      plan.warns.map(function (w) { return '<p class="note">' + w + "</p>"; }).join("") +
      (base.source === "offline" && base.err ? '<p class="hint" style="margin:4px 0">远端基线不可用（' + esc(base.err) + "）。</p>" : "");

    const assetLine = plan.assets.length
      ? '<div class="diff-assets">图片 (' + plan.assets.length + ")：" +
        plan.assets.map(function (a) { return "<code>blogs/assets/" + esc(a.name) + "</code>"; }).join(" · ") + "</div>"
      : "";

    return '<details class="diff-card" open>' +
      '<summary>' + statusBadge +
      '<span class="diff-path">' + esc(plan.path) + "</span>" +
      '<span class="badge ok">+' + diff.added + '</span><span class="badge err">-' + diff.removed + "</span>" +
      '<button type="button" class="diff-unstage" data-unstage-id="' + esc(it.draft.id) + '">移出</button>' +
      "</summary>" +
      '<div class="diff-card-body">' + notesHtml + assetLine + renderUnifiedDiffHtml(diff) + "</div>" +
      "</details>";
  }).join("");

  const untouched = all.length - staged.length;
  const assetCount = Object.keys(assetSet).length;
  const sumEl = $("#pub-summary");
  if (sumEl) {
    sumEl.textContent = "+" + totalAdd + " / -" + totalDel + " 行" +
      (assetCount ? " · " + assetCount + " 张图片" : "") +
      (untouched > 0 ? " · 未勾选 " + untouched + " 篇不提交" : "");
  }
  syncPublishButtonState(staged.length, anyError, true);
  return { staged: staged, diffs: items };
}

async function freeBranch(name) {
  for (let n = 2; n < 30; n++) {
    if (!(await ghMaybe("GET", repoApi("/git/ref/heads/" + encPath(name + "-" + n))))) return name + "-" + n;
  }
  throw new GhError(422, "找不到可用的分支名");
}

export async function publish(opts) {
  opts = opts || {};
  if (_pubBusy) return null;
  initPrLockTemplate();

  let staged = stagedDrafts();
  if (!staged.length && opts.stageCurrent && state.cur) {
    setDraftBlogPublish(state.cur, true);
    staged = stagedDrafts();
  }

  $("#pub-out").innerHTML = "";
  renderSteps(-1);

  if (!staged.length) {
    pubBox("err", "请先勾选要发布的文稿", "<p>出于安全隔离设计，本地新建、导入或同步至 Vault 的 Markdown <strong>默认不发布到博客页</strong>。</p>" +
      "<p>请先在上方「待发布清单」中勾选需要发布的文章并核对 Unified Diff。</p>");
    renderPublish();
    return { ok: false, reason: "unstaged" };
  }

  const plans = staged.map(publishPlan);
  const allErrors = [];
  plans.forEach(function (p) {
    p.errors.forEach(function (e) { allErrors.push("<code>" + esc(p.path) + "</code>：" + e); });
  });
  if (allErrors.length) {
    pubBox("err", "还不能发布", allErrors.map(function (x) { return "<p>" + x + "</p>"; }).join("") +
      pubBtns(["meta", "去「信息」修改", true]));
    return { ok: false, reason: "invalid" };
  }

  if (!_prHooks.isPubEnabled() || !tok.get() || tokState.bad) {
    renderPublish();
    return { ok: false, reason: "locked" };
  }

  saveNow();
  _pubBusy = true;
  let stepIdx = 0;
  renderPublish();

  try {
    renderSteps(0, "run");
    const repo = await ghReq("GET", repoApi(""));
    if (repo && repo.permissions && repo.permissions.push === false) {
      const np = new GhError(403, "no push");
      np.code = "nopush";
      throw np;
    }

    stepIdx = 1;
    renderSteps(1, "run");

    const single = staged.length === 1;
    const primaryDraft = staged[0];
    const primaryPlan = plans[0];
    const baseResults = [];

    for (let i = 0; i < plans.length; i++) {
      const onBase = await ghMaybe("GET", repoApi("/contents/" + encPath(plans[i].path) + "?ref=" + encodeURIComponent(GH.base)));
      baseResults.push({ draft: staged[i], plan: plans[i], onBase: onBase });
    }

    if (single) {
      const onBase = baseResults[0].onBase;
      const ours = primaryDraft.pub && primaryDraft.pub.path === primaryPlan.path;
      if (primaryPlan.src && onBase && onBase.sha !== primaryDraft.src.sha && !opts.overwrite) {
        _pubPending = opts;
        renderSteps(1, "wait");
        pubBox("warn", "线上版本已变", "<p>你载入这篇之后，<code>" + esc(GH.base) + "</code> 上的 <code>" + esc(primaryPlan.path) +
          "</code> 又被改过（可能是别的 PR 已合并）。继续提交会让这个 PR 用你的版本替换那些改动，合并前请在 GitHub 上核对 diff。</p>" +
          pubBtns(["overwrite", "仍然提交我的版本", true], ["reload", "载入线上最新"]));
        return { ok: false, reason: "stale" };
      }
      if (onBase && !opts.overwrite && !ours && !primaryPlan.src) {
        _pubPending = opts;
        renderSteps(1, "wait");
        pubBox("warn", "文件已存在", "<p><code>" + esc(GH.base) + "</code> 上已经有 <code>" + esc(primaryPlan.path) +
          "</code>。继续会以「修改已有文章」开 PR，合并后覆盖线上版本。</p>" +
          pubBtns(["overwrite", "作为修改提交", true], ["rename", "改文件名"]));
        return { ok: false, reason: "file-exists" };
      }
    } else if (!opts.overwrite) {
      const conflicts = baseResults.filter(function (it) {
        const ours = it.draft.pub && it.draft.pub.path === it.plan.path;
        return it.onBase && !ours && !it.plan.src;
      });
      if (conflicts.length) {
        _pubPending = opts;
        renderSteps(1, "wait");
        pubBox("warn", "部分文件在线上已存在", "<p>" + conflicts.map(function (c) { return "<code>" + esc(c.plan.path) + "</code>"; }).join("、") +
          " 在 <code>" + esc(GH.base) + "</code> 上已存在，继续将会覆盖更新。</p>" +
          pubBtns(["overwrite", "确认覆盖并继续提交", true]));
        return { ok: false, reason: "file-exists" };
      }
    }

    const oursSingle = single && primaryDraft.pub && primaryDraft.pub.path === primaryPlan.path;
    const defaultBranch = single
      ? ((oursSingle && primaryDraft.pub.branch) || primaryPlan.branch)
      : ("write/" + today() + "-batch-" + branchSlug(primaryDraft));
    let branch = opts.branch || defaultBranch;
    let ref = await ghMaybe("GET", repoApi("/git/ref/heads/" + encPath(branch)));

    if (ref && opts.mode === "new") {
      branch = await freeBranch(defaultBranch);
      ref = null;
    } else if (ref && opts.mode !== "update") {
      _pubPending = Object.assign({}, opts, { branch: branch });
      renderSteps(1, "wait");
      const mine = single && primaryDraft.pub && primaryDraft.pub.branch === branch;
      pubBox("warn", "分支已存在", "<p><code>" + esc(branch) + "</code> 已经在仓库里" +
        (mine ? "（这篇稿件上次开的 PR #" + esc(primaryDraft.pub.number) + " 用的就是它）" : "") +
        "。更新它会在这个分支上追加提交，已开的 PR 会自动带上改动；也可以另开一个新分支和新 PR。</p>" +
        pubBtns(["update", "更新这个分支", true], ["new", "新开一个分支"]));
      return { ok: false, reason: "branch-exists", branch: branch };
    }

    if (!ref) {
      const base = await ghReq("GET", repoApi("/git/ref/heads/" + encodeURIComponent(GH.base)));
      await ghReq("POST", repoApi("/git/refs"), { ref: "refs/heads/" + branch, sha: base.object.sha });
    }

    stepIdx = 2;
    renderSteps(2, "run");
    const uploaded = await uploadPlanAssets(plans, branch);

    stepIdx = 3;
    renderSteps(3, "run");
    let anyChanged = false;
    for (let i = 0; i < baseResults.length; i++) {
      const item = baseResults[i];
      const content = b64utf8(item.plan.file);
      const existing = await ghMaybe("GET", repoApi("/contents/" + encPath(item.plan.path) + "?ref=" + encodeURIComponent(branch)));
      if (existing && existing.type && existing.type !== "file") throw new GhError(422, item.plan.path + " 在仓库里不是文件");
      const same = existing && String(existing.content || "").replace(/\s+/g, "") === content;
      if (!same) {
        anyChanged = true;
        await ghReq("PUT", repoApi("/contents/" + encPath(item.plan.path)), {
          message: "post: " + (existing ? "更新" : "新增") + "「" + item.plan.title + "」",
          content: content,
          branch: branch,
          sha: existing ? existing.sha : undefined,
        });
      }
    }

    stepIdx = 4;
    renderSteps(4, "run");
    const updateAny = baseResults.some(function (it) { return !!it.onBase; });
    const open = await ghReq("GET", repoApi("/pulls?state=open&base=" + encodeURIComponent(GH.base) + "&head=" + encodeURIComponent(GH.owner + ":" + branch)));
    let pr = open && open[0];
    const reused = !!pr;
    if (!pr) {
      pr = await ghReq("POST", repoApi("/pulls"), {
        title: prTitle(primaryPlan, updateAny, staged.length),
        head: branch,
        base: GH.base,
        body: prBody(primaryPlan, primaryDraft, updateAny, baseResults),
      });
    }

    renderSteps(PR_STEPS.length);
    tokState.ok = true;
    invalidateBaselineCache();

    staged.forEach(function (d, idx) {
      const p = plans[idx];
      d.pub = { branch: branch, path: p.path, url: pr.html_url, number: pr.number, at: Date.now() };
      d.blogPublish = false;
      persistDraft(d);
    });
    _prHooks.renderStageStatus();

    const allWarns = [];
    plans.forEach(function (p) { p.warns.forEach(function (w) { allWarns.push(w); }); });
    pubBox(
      "ok",
      "PR #" + esc(pr.number) + (reused ? " 已更新" : " 已打开"),
      "<p>本次仅发布了已勾选的 <strong>" + staged.length + " 篇</strong>稿件。" +
      (uploaded ? "上传了 " + uploaded + " 张图片。" : "") +
      (!anyChanged ? "文件内容没有变化。" : "") +
      "<code>" + esc(branch) + "</code> → <code>" + esc(GH.base) +
      "</code>。在 GitHub 上审阅后手动合并，合并后自动部署。</p>" +
      allWarns.map(function (x) { return '<p class="note">' + x + "</p>"; }).join("") +
      '<a class="url" id="pub-url" href="' + esc(pr.html_url) + '" target="_blank" rel="noopener noreferrer">' + esc(pr.html_url) + "</a>" +
      '<div class="two"><button class="pbtn block" type="button" data-pub="copy">复制链接</button>' +
      '<a class="pbtn primary block" href="' + esc(pr.html_url) + '" target="_blank" rel="noopener noreferrer">打开 PR</a></div>'
    );
    toast(reused ? "已更新 PR #" + pr.number : "已开 PR #" + pr.number);
    return { ok: true, url: pr.html_url, number: pr.number, branch: branch, reused: reused, count: staged.length };
  } catch (e) {
    if (!(e instanceof GhError)) e = new GhError(-2, String(e && e.message || e));
    if (stepIdx === 1 && e.status === 422 && /already exists/i.test(e.message)) {
      _pubPending = Object.assign({}, opts, { mode: "new" });
    }
    renderSteps(stepIdx, "err");
    if (isTokenProblem(e) && stepIdx === 0) tokState.bad = ghMsg(e, repoSlugOf(GH));
    else if (e.status === 401 || (e.status === 403 && !/rate limit/i.test(e.message))) tokState.bad = ghMsg(e, repoSlugOf(GH));
    pubBox(
      "err",
      "发布失败",
      "<p>" + esc(ghMsg(e, repoSlugOf(GH))) + "</p>" +
      (e.status === 0 ? "<p>现在的稿件仍保存在本机，可以先「下载 .md」备份。</p>" : "") +
      pubBtns(tokState.bad ? ["token", "设置连接器", true] : ["retry", "重试", true], tokState.bad ? null : ["token", "检查令牌"])
    );
    return { ok: false, reason: "error", status: e.status };
  } finally {
    _pubBusy = false;
    const rem = stagedDrafts().length;
    if (rem === 0) preparePublishReview({ forceRefresh: false });
    else syncPublishButtonState(rem, false, true);
  }
}

/* ================= live edit / remote picker ================= */
export function normPath(raw) {
  let s = String(raw || "").trim();
  try { s = decodeURIComponent(s); } catch (e) { /* keep as typed */ }
  s = s.replace(/^[a-z]+:\/\/[^/]+/i, "").replace(/[?#].*$/, "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (/^posts\//.test(s)) s = "blogs/" + s;
  s = s.replace(/\.html$/, ".md");
  if (!/^blogs\/posts\/(?:[^/]+\/)*[^/]+\.md$/.test(s)) return "";
  if (s.split("/").some(function (p) { return !p || p[0] === "."; })) return "";
  return s;
}

function rmBox(kind, head, html) {
  const box = $("#rm-out");
  if (box) box.innerHTML = '<div class="pub-box is-' + kind + '"><div class="h">' + head + '</div><div class="b">' + html + "</div></div>";
}

function rmBtns(a, b) {
  return '<div class="two">' + [a, b].filter(Boolean).map(function (x) {
    return '<button class="pbtn block' + (x[2] ? " primary" : "") + '" type="button" data-rm="' + x[0] + '">' + x[1] + "</button>";
  }).join("") + "</div>";
}

function linkedDraft(path) {
  return allLiveDrafts().filter(function (d) { return d.src && d.src.path === path; })[0] || null;
}

function useRemote(d, msg) {
  _prHooks.openDraft(d, true);
  state.dirty = true;
  saveNow();
  remote.cache = null;
  _prHooks.hideSheet(false);
  _prHooks.setView("write");
  toast(msg);
  return { ok: true, id: d.id, path: d.src.path };
}

export async function loadRemote(raw, opts) {
  opts = opts || {};
  if (remote.busy) return null;
  const path = normPath(raw);
  const sheet = $("#sheet-remote");
  if (sheet && !sheet.classList.contains("is-open")) {
    pk.hold = true;
    _prHooks.showSheet("remote");
    pk.hold = false;
  }
  const rmIn = $("#rm-in");
  if (rmIn) rmIn.value = path || String(raw || "");
  remote.picked = !!opts.picked;
  const adv = $("#rm-adv");
  if (adv && !opts.picked) adv.open = true;
  if (!path) {
    rmBox("err", "路径无效", "<p>只能编辑 <code>blogs/posts/</code> 下的 <code>.md</code> 文件，例如 <code>blogs/posts/toy/10pi.md</code>，也可以粘贴文章网址。</p>");
    return { ok: false, reason: "invalid" };
  }
  remote.path = path;
  const anon = !tok.get() || !!tokState.bad;
  remote.pending = false;
  remote.busy = true;
  rmBox("run", "载入中", "<p>正在从 <code>" + esc(GH.base) + "</code> 读取 <code>" + esc(path) + "</code>…</p>");
  try {
    const j = remote.cache && remote.cache.path === path && opts.cached
      ? remote.cache
      : await ghReq("GET", repoApi("/contents/" + encPath(path) + "?ref=" + encodeURIComponent(GH.base)), null, anon);
    if (!j || j.type !== "file") throw new GhError(422, path + " 不是文件");
    if (j.encoding && j.encoding !== "base64") throw new GhError(422, "文件太大，GitHub 不返回内容（超过 1 MB）");
    remote.cache = { path: path, type: j.type, sha: j.sha, content: j.content, encoding: j.encoding };
    if (!anon) tokState.ok = true;
    const text = unb64utf8(j.content || "");
    const have = linkedDraft(path);
    if (have && !opts.fresh) {
      const edited = have.updated > have.src.at;
      if (have.src.sha === j.sha) return useRemote(have, edited ? "继续本机稿件（线上没有新改动）" : "已打开「" + path.split("/").pop() + "」");
      if (!edited) {
        const again = fromRemote(text, path, j.sha);
        again.id = have.id;
        again.created = have.created;
        again.pub = have.pub;
        again.blogPublish = false;
        return useRemote(again, "已刷新为 " + GH.base + " 上的最新版本");
      }
      rmBox("warn", "两边都有改动", "<p>本机稿件有未发布的改动，而 <code>" + esc(GH.base) + "</code> 上的这篇在你载入后也被改过。</p>" +
        "<p>可以继续改本机稿件，或把线上最新版本载入为<b>另一份</b>稿件（本机稿件保留）。</p>" +
        rmBtns(["keep", "继续本机稿件", true], ["fresh", "载入线上最新"]));
      remote.keep = have.id;
      return { ok: false, reason: "conflict" };
    }
    return useRemote(fromRemote(text, path, j.sha), "已从 " + GH.base + " 载入 " + path.split("/").pop());
  } catch (e) {
    if (!(e instanceof GhError)) e = new GhError(-2, String(e && e.message || e));
    if (anon && (e.status === 401 || e.status === 403 || e.status === 429)) {
      remote.pending = true;
      rmBox("warn", "需要令牌", "<p>不带令牌读取 <code>" + esc(path) + "</code> 被 GitHub 拒绝（" +
        (/rate limit/i.test(e.message) ? "未登录请求的速率限制" : "HTTP " + e.status) + "）。在「连接器」设置 GitHub 令牌后会自动继续载入。</p>" +
        rmBtns(["token", "设置令牌", true]));
      return { ok: false, reason: "locked" };
    }
    if (e.status === 401 || (e.status === 403 && !/rate limit/i.test(e.message))) tokState.bad = ghMsg(e, repoSlugOf(GH));
    const msg = e.status === 404
      ? "在 " + GH.base + " 分支上找不到 " + path + "（404）。可能路径写错、文章已改名，或令牌没有授权 " + repoSlugOf(GH) + "。"
      : ghMsg(e, repoSlugOf(GH));
    rmBox("err", "载入失败", "<p>" + esc(msg) + "</p>" +
      rmBtns(tokState.bad ? ["token", "设置令牌", true] : ["retry", "重试", true], tokState.bad ? null : ["token", "检查令牌"]));
    return { ok: false, reason: "error", status: e.status };
  } finally {
    remote.busy = false;
    renderPublish();
  }
}

function pkMode() {
  return tok.get() && !tokState.bad ? "repo" : "public";
}

function pkBuild(paths, pub) {
  const root = { dirs: {}, files: {} };
  paths.forEach(function (p) {
    const segs = p.split("/");
    const name = segs.pop();
    let node = root;
    if (!/\.md$/i.test(name) || /^[._]/.test(name)) return;
    if (segs.some(function (x) { return !x || x[0] === "." || PK_SKIP.test(x); })) return;
    segs.forEach(function (x) { node = node.dirs[x] || (node.dirs[x] = { dirs: {}, files: {} }); });
    node.files[name] = !!pub && !pub[p];
  });
  return root;
}

function pkBlobs(tree, pre) {
  return (tree || []).filter(function (x) { return x.type === "blob" && x.path.indexOf(pre) === 0; })
    .map(function (x) { return x.path.slice(pre.length); });
}

function pkRepoPaths() {
  const up = PK_ROOT.split("/");
  function viaParent() {
    return ghReq("GET", repoApi("/contents/" + encPath(up.slice(0, -1).join("/")) + "?ref=" + encodeURIComponent(GH.base))).then(function (list) {
      const t = (list || []).filter(function (x) { return x.type === "dir" && x.name === up[up.length - 1]; })[0];
      if (!t) throw new GhError(404, PK_ROOT);
      return ghReq("GET", repoApi("/git/trees/" + t.sha + "?recursive=1")).then(function (sub) { return pkBlobs(sub.tree, ""); });
    });
  }
  return ghReq("GET", repoApi("/git/trees/" + encodeURIComponent(GH.base + ":" + PK_ROOT) + "?recursive=1")).then(function (j) {
    return j && !j.truncated && Array.isArray(j.tree) ? pkBlobs(j.tree, "") : viaParent();
  }, function (e) {
    if (e && (e.status === 404 || e.status === 422)) return viaParent();
    throw e;
  });
}

function pkPublicPaths() {
  const urls = [];
  if (/^https?:$/.test(location.protocol)) urls.push(new URL("../" + SITE.index, location.href).href);
  if (urls.indexOf(SITE.origin + "/" + SITE.index) < 0) urls.push(SITE.origin + "/" + SITE.index);
  function next(i) {
    if (i >= urls.length) return Promise.reject(new GhError(0, "public index"));
    return window.fetch(urls[i], { credentials: "omit", referrerPolicy: "no-referrer", cache: "no-cache" })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (j) {
        if (!Array.isArray(j)) throw new Error("index");
        return j.map(function (c) { const p = normPath(c && c.url); return p ? p.slice(PK_ROOT.length + 1) : ""; }).filter(Boolean);
      })
      .catch(function () { return next(i + 1); });
  }
  return next(0);
}

function pkFetch(mode) {
  if (mode === "public") return pkPublicPaths().then(function (ps) { return pkBuild(ps, null); });
  const pub = pkPublicPaths().then(function (ps) {
    const m = {};
    ps.forEach(function (p) { m[p] = 1; });
    return m;
  }, function () { return null; });
  return Promise.all([pkRepoPaths(), pub]).then(function (r) { tokState.ok = true; return pkBuild(r[0], r[1]); });
}

function pkItems(node) {
  const cmp = function (a, b) { return a.localeCompare(b); };
  return Object.keys(node.dirs).sort(cmp).map(function (n) { return { name: n, dir: true }; })
    .concat(Object.keys(node.files).sort(cmp).map(function (n) { return { name: n, dir: false, draft: node.files[n] }; }));
}

function pkSelect(i, head, opts, on, set) {
  return '<div class="affix' + (set ? " is-set" : "") + '" style="--d:' + i + '"><span>' + esc(head) + "</span>" +
    '<select data-i="' + i + '" aria-label="' + esc(head) + ' 下的目录或文章"' + (on ? "" : " disabled") + ">" +
    opts + '</select><span aria-hidden="true">▾</span></div>';
}

function pkRender() {
  let html;
  if (pk.busy || pk.err) html = pkSelect(0, "posts/", "<option>" + (pk.err ? "读取失败" : "读取中…") + "</option>", false);
  else html = pk.levels.map(function (lv, i) {
    const items = pkItems(lv.node);
    const opts = !items.length ? "<option>（空）</option>"
      : '<option value=""' + (lv.pick ? "" : " selected") + " disabled>选择 · " + items.length + " 项</option>" +
        items.map(function (x) {
          return '<option value="' + esc((x.dir ? "d:" : "f:") + x.name) + '"' + (lv.pick === x.name ? " selected" : "") + ">" +
            esc(x.dir ? x.name + "/" : x.name.replace(/\.md$/i, "") + (x.draft ? " · 未发布" : "")) + "</option>";
        }).join("");
    return pkSelect(i, lv.dir.split("/").pop() + "/", opts, items.length, lv.pick);
  }).join("") || (pk.idle ? '<button class="pbtn block" type="button" data-pk="start">从列表选择…</button>' : "");
  const box = $("#pk");
  if (box) box.innerHTML = html;
  const srcEl = $("#pk-src");
  if (srcEl) srcEl.textContent = !pk.tree || pk.idle || pk.busy || pk.err ? "" : pk.tree.mode === "repo" ? repoSlugOf(GH) + " 仓库 · 含未发布" : "已发布的文章";
  const reEl = $("#pk-re");
  if (reEl) reEl.disabled = pk.busy || pk.idle;
}

function pkShow() {
  let dir = PK_ROOT;
  let node = pk.tree.root;
  const rest = pk.want.indexOf(PK_ROOT + "/") === 0 ? pk.want.slice(PK_ROOT.length + 1).split("/") : [];
  pk.levels = [];
  while (node) {
    const lv = { dir: dir, node: node, pick: "" };
    const seg = rest.shift();
    pk.levels.push(lv);
    if (seg && node.dirs[seg]) { lv.pick = seg; dir += "/" + seg; node = node.dirs[seg]; }
    else { if (seg && seg in node.files) lv.pick = seg; node = null; }
  }
  pkRender();
}

export function pkStart(want, fresh) {
  const run = ++pk.run;
  const mode = pkMode();
  const cur = state.cur;
  pk.idle = false;
  pk.err = false;
  pk.pending = false;
  pk.levels = [];
  pk.want = want != null ? want : cur && cur.src ? cur.src.path : "";
  if (pk.tree && pk.tree.mode === mode && !fresh) { pk.busy = false; pkShow(); return; }
  pk.busy = true;
  pkRender();
  pkFetch(mode).then(function (root) {
    if (run !== pk.run) return;
    pk.busy = false;
    pk.tree = { mode: mode, root: root };
    pkShow();
  }, function (e) {
    if (run !== pk.run) return;
    pk.busy = false;
    if (!(e instanceof GhError)) e = new GhError(-2, String(e && e.message || e));
    if (mode === "repo" && (e.status === 401 || (e.status === 403 && !/rate limit/i.test(e.message)))) {
      tokState.bad = ghMsg(e, repoSlugOf(GH));
      _prHooks.renderMoreSummary();
      renderPublish();
      rmBox("warn", "令牌不可用", "<p>" + esc(tokState.bad) + " 下面先列出已发布的文章；修好令牌后可以看到仓库里的全部文章。</p>" + rmBtns(["token", "设置令牌", true]));
      pkStart(pk.want);
      pk.pending = true;
      return;
    }
    pk.err = true;
    pk.pending = true;
    pkRender();
    const msg = mode === "public"
      ? "读不到博客的公开文章列表（离线，或页面不是从博客打开的）。在「连接器」设置 GitHub 令牌后可以直接列出仓库里的文章。"
      : ghMsg(e, repoSlugOf(GH));
    rmBox("err", "列表读取失败", "<p>" + esc(msg) + "</p>" + rmBtns(["relist", "重试", true], ["token", mode === "public" ? "设置令牌" : "检查令牌"]));
  });
}

export function pkIdle() {
  pk.run++;
  pk.levels = [];
  pk.idle = true;
  pk.busy = false;
  pk.err = false;
  pkRender();
}

function pkTrail() {
  const last = pk.levels.filter(function (lv) { return lv.pick; }).pop();
  return last ? last.dir + "/" + last.pick : pk.want;
}

export function pkRetry() {
  $("#rm-out").innerHTML = "";
  pkStart(pkTrail(), true);
}

export function bindPrHandlers() {
  initPrLockTemplate();

  $("#pub-stage-list").addEventListener("change", function (e) {
    const cb = e.target.closest("input[data-stage-id]");
    if (!cb) return;
    setDraftBlogPublish(cb.dataset.stageId, cb.checked);
    preparePublishReview({ forceRefresh: false });
  });

  $("#pub-diff-list").addEventListener("click", function (e) {
    const btn = e.target.closest("[data-unstage-id]");
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    setDraftBlogPublish(btn.dataset.unstageId, false);
    preparePublishReview({ forceRefresh: false });
  });

  $("#btn-pub-show-all").addEventListener("click", function () {
    _pubShowAll = !_pubShowAll;
    preparePublishReview({ forceRefresh: false });
  });

  $("#btn-pub-refresh").addEventListener("click", function () {
    preparePublishReview({ forceRefresh: true });
  });

  $("#btn-publish").addEventListener("click", function () {
    publish();
  });

  $("#pub-out").addEventListener("click", function (e) {
    const b = e.target.closest("[data-pub]");
    if (!b) return;
    const act = b.dataset.pub;
    const pend = _pubPending || {};
    if (act === "copy") copyText($("#pub-url").href, "已复制 PR 链接");
    else if (act === "overwrite") publish(Object.assign({}, pend, { overwrite: true }));
    else if (act === "update") publish(Object.assign({}, pend, { mode: "update" }));
    else if (act === "new") publish(Object.assign({}, pend, { mode: "new", branch: null }));
    else if (act === "retry") publish(pend);
    else if (act === "token") _prHooks.openConnectors();
    else if (act === "reload" && state.cur && state.cur.src) loadRemote(state.cur.src.path, { fresh: true });
    else if (act === "rename" || act === "meta") {
      _prHooks.hideSheet(false);
      _prHooks.setView("meta");
      if (act === "rename") setTimeout(function () { $("#f-slug").focus(); }, 80);
    }
  });

  $("#btn-rm-load").addEventListener("click", function () { loadRemote($("#rm-in").value); });
  $("#rm-in").addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); loadRemote(this.value); }
  });
  $("#rm-out").addEventListener("click", function (e) {
    const b = e.target.closest("[data-rm]");
    if (!b) return;
    const act = b.dataset.rm;
    if (act === "token") _prHooks.openConnectors();
    else if (act === "retry") loadRemote(remote.path, { picked: remote.picked });
    else if (act === "relist") pkRetry();
    else if (act === "fresh") loadRemote(remote.path, { fresh: true, cached: true, picked: remote.picked });
    else if (act === "keep") {
      const d = loadDraft(remote.keep) || linkedDraft(remote.path);
      if (d) useRemote(d, "继续本机稿件");
    }
  });

  $("#pk").addEventListener("change", function (e) {
    const sel = e.target.closest("select");
    if (!sel || !sel.value) return;
    const i = +sel.dataset.i;
    const lv = pk.levels[i];
    const name = sel.value.slice(2);
    pk.levels = pk.levels.slice(0, i + 1);
    lv.pick = name;
    $("#rm-out").innerHTML = "";
    if (sel.value[0] === "d") pk.levels.push({ dir: lv.dir + "/" + name, node: lv.node.dirs[name], pick: "" });
    pkRender();
    if (sel.value[0] === "f") loadRemote(lv.dir + "/" + name, { picked: true });
  });
  $("#pk").addEventListener("click", function (e) {
    if (e.target.closest("[data-pk=start]")) { $("#rm-out").innerHTML = ""; pkStart(); }
  });
  $("#pk-re").addEventListener("click", pkRetry);
}
