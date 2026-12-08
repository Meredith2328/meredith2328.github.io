import { TOKEN_KEY, CLOUD_TOKEN_KEY, GH_DEFAULT } from "../constants.js";

export const GH = {
  api: GH_DEFAULT.api,
  owner: GH_DEFAULT.owner,
  repo: GH_DEFAULT.repo,
  base: GH_DEFAULT.base,
};

export function setGhTarget(repoSlug, baseBranch) {
  const cleanRepo = String(repoSlug || "").trim();
  const m = cleanRepo.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (m) {
    GH.owner = m[1];
    GH.repo = m[2];
  } else {
    GH.owner = GH_DEFAULT.owner;
    GH.repo = GH_DEFAULT.repo;
  }
  GH.base = String(baseBranch || "").trim() || GH_DEFAULT.base;
}

export function repoSlugOf(g) {
  const t = g || GH;
  return t.owner + "/" + t.repo;
}

export const tok = {
  get: function () {
    try { return sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY) || ""; } catch (e) { return ""; }
  },
  where: function () {
    try {
      if (sessionStorage.getItem(TOKEN_KEY)) return "session";
      if (localStorage.getItem(TOKEN_KEY)) return "local";
    } catch (e) { /* storage blocked */ }
    return "";
  },
  set: function (v, remember) {
    tok.clear();
    if (!v) return;
    (remember ? localStorage : sessionStorage).setItem(TOKEN_KEY, v);
  },
  clear: function () {
    try { sessionStorage.removeItem(TOKEN_KEY); } catch (e) { /* ignore */ }
    try { localStorage.removeItem(TOKEN_KEY); } catch (e) { /* ignore */ }
  },
};

export const cloudTok = {
  get: function () {
    try { return sessionStorage.getItem(CLOUD_TOKEN_KEY) || localStorage.getItem(CLOUD_TOKEN_KEY) || ""; } catch (e) { return ""; }
  },
  where: function () {
    try {
      if (sessionStorage.getItem(CLOUD_TOKEN_KEY)) return "session";
      if (localStorage.getItem(CLOUD_TOKEN_KEY)) return "local";
    } catch (e) { /* storage blocked */ }
    return "";
  },
  set: function (v, remember) {
    cloudTok.clear();
    if (!v) return;
    (remember ? localStorage : sessionStorage).setItem(CLOUD_TOKEN_KEY, v);
  },
  clear: function () {
    try { sessionStorage.removeItem(CLOUD_TOKEN_KEY); } catch (e) { /* ignore */ }
    try { localStorage.removeItem(CLOUD_TOKEN_KEY); } catch (e) { /* ignore */ }
  },
};

export const tokState = { bad: "", ok: false };

export function maskToken(t) {
  if (!t || t.length < 12) return "…";
  const head = /^github_pat_/.test(t) ? 11 : /^gh[a-z]_/.test(t) ? 4 : 0;
  return t.slice(0, head) + "…" + t.slice(-4);
}

export function GhError(status, message, data) {
  this.status = status;
  this.message = message || "";
  this.data = data || null;
}

export function repoApi(p) {
  return "/repos/" + GH.owner + "/" + GH.repo + p;
}

export function encPath(p) {
  return p.split("/").map(encodeURIComponent).join("/");
}

export function ghReq(method, path, data, anon) {
  const token = anon ? "" : tok.get();
  if (!token && !anon) return Promise.reject(new GhError(-1));
  if (navigator.onLine === false) return Promise.reject(new GhError(0, "offline"));
  const headers = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  if (token) headers.Authorization = "Bearer " + token;
  if (data) headers["Content-Type"] = "application/json";
  return window.fetch(GH.api + path, {
    method: method,
    headers: headers,
    body: data ? JSON.stringify(data) : undefined,
    mode: "cors",
    credentials: "omit",
    referrerPolicy: "no-referrer",
    cache: "no-store",
  }).then(function (r) {
    return r.text().then(function (t) {
      let j = null;
      try { j = t ? JSON.parse(t) : null; } catch (e) { j = null; }
      if (!r.ok) throw new GhError(r.status, (j && j.message) || r.statusText, j);
      return j;
    });
  }, function () { throw new GhError(0, "network"); });
}

export function ghMaybe(method, path) {
  return ghReq(method, path).catch(function (e) {
    if (e.status === 404) return null;
    throw e;
  });
}

export function ghMsg(e, repoName) {
  const target = repoName || repoSlugOf(GH);
  const m = (e && e.message) || "";
  switch (e && e.status) {
    case -1: return "还没有设置令牌。";
    case 0: return "网络不可用或请求被拦截。稿件仍保存在本机，联网后再试。";
    case 401: return "令牌无效、已过期或已被撤销（401）。";
    case 403:
      if (e.code === "nopush") return "这个令牌所属的账号对 " + target + " 没有写权限（403）。";
      if (/rate limit/i.test(m)) return "触发了 GitHub 速率限制（403），请稍后再试。";
      return "令牌权限不足（403）：需要 Contents 与 Pull requests 两项 Read and write，并且已授权 " + target + "。";
    case 404: return "找不到仓库或分支（404）：令牌可能没有授权 " + target + "。";
    case 409: return "GitHub 报告冲突（409）：分支刚被改动过，请重试。";
    case 422: return "GitHub 拒绝了请求（422）：" + m;
    default: return "GitHub 返回 " + e.status + "：" + m;
  }
}

export function isTokenProblem(e) {
  return e.status === 401 || (e.status === 403 && !/rate limit/i.test(e.message)) || e.status === 404;
}

export function cloudReq(baseUrl, method, endpoint, data, anon) {
  const base = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (!base) return Promise.reject(new GhError(-1, "未填写云端 Hub 地址"));
  const token = anon ? "" : cloudTok.get();
  if (!token && !anon) return Promise.reject(new GhError(-1, "未设置 Sync Token"));
  if (navigator.onLine === false) return Promise.reject(new GhError(0, "offline"));
  const headers = {};
  if (token) headers.Authorization = "Bearer " + token;
  if (data !== undefined && data !== null) headers["Content-Type"] = "application/json";
  const ac = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ac ? setTimeout(function () { ac.abort(); }, 12000) : 0;
  const targetUrl = base + endpoint;
  return window.fetch(targetUrl, {
    method: method,
    headers: headers,
    body: data != null ? JSON.stringify(data) : undefined,
    mode: "cors",
    credentials: "omit",
    referrerPolicy: "no-referrer",
    cache: "no-store",
    signal: ac ? ac.signal : undefined,
  }).then(function (r) {
    clearTimeout(timer);
    return r.text().then(function (t) {
      let j = null;
      try { j = t ? JSON.parse(t) : null; } catch (e) { j = null; }
      if (!r.ok) throw new GhError(r.status, (j && (j.error || j.message)) || r.statusText, j);
      return j;
    });
  }, function (err) {
    clearTimeout(timer);
    if (err instanceof GhError) throw err;
    throw new GhError(0, (err && err.name === "AbortError") ? "timeout" : "network");
  });
}
