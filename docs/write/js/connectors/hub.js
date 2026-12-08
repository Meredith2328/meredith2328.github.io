import { blobB64, gitBlobSha1 } from "../utils.js";
import { cloudTok, cloudReq } from "./credentials.js";

export function detectCloudBase() {
  if (!/^https?:$/.test(location.protocol)) return "";
  if (!/\/write\/?(?:index\.html)?$/.test(location.pathname)) return "";
  const base = location.pathname.replace(/\/write\/?(?:index\.html)?$/, "");
  return base && base !== "/tools" ? base : "";
}

export function resolveCloudBase(u) {
  const raw = String(u == null ? "" : u).trim();
  if (!raw) return "";
  try {
    return new URL(raw, location.href).toString().replace(/\/+$/, "");
  } catch (e) {
    return raw.replace(/\/+$/, "");
  }
}

export function hubConfigured(cfg) {
  return !!(cfg && cfg.mode === "cloud" && resolveCloudBase(cfg.cloudUrl) && cloudTok.get());
}

export function hubPing(cloudUrl) {
  return cloudReq(resolveCloudBase(cloudUrl), "GET", "/api/v1/ping");
}

export async function hubPullTree(cloudUrl) {
  const base = resolveCloudBase(cloudUrl);
  const tr = await cloudReq(base, "GET", "/api/v1/tree");
  const files = (tr && tr.files) || [];
  const assetMap = {};
  files.forEach(function (f) { if (f.kind === "asset") assetMap[f.path] = f.sha; });
  const mdItems = files.filter(function (f) { return f.kind === "md"; }).map(function (f) {
    return { path: f.path, title: f.title || f.path.split("/").pop(), view: f.view || "blog", sha: f.sha };
  });
  return { files: files, mdItems: mdItems, assetMap: assetMap };
}

export async function hubPullFile(cloudUrl, relPath, allowAnon) {
  const base = resolveCloudBase(cloudUrl);
  const got = await cloudReq(base, "GET", "/api/v1/file?path=" + encodeURIComponent(relPath), null, allowAnon && !cloudTok.get());
  return { content: (got && got.content) || "", sha: (got && got.sha) || "" };
}

export async function hubUploadAssets(cloudUrl, pics, syncRT) {
  if (!pics.length) return;
  const base = resolveCloudBase(cloudUrl);
  if (!syncRT.remoteAssets) {
    try {
      const tr = await hubPullTree(base);
      syncRT.remoteAssets = tr.assetMap;
    } catch (e) {
      syncRT.remoteAssets = {};
    }
  }
  for (let i = 0; i < pics.length; i++) {
    const r = pics[i];
    const ap = "assets/" + r.name;
    const ab = new Uint8Array(await r.blob.arrayBuffer());
    const asha = await gitBlobSha1(ab);
    if (syncRT.remoteAssets[ap] === asha) continue;
    await cloudReq(base, "PUT", "/api/v1/asset", { path: ap, content_b64: await blobB64(r.blob) });
    syncRT.remoteAssets[ap] = asha;
  }
}

export async function hubPushFile(cloudUrl, opts) {
  const base = resolveCloudBase(cloudUrl);
  const targetPath = opts.targetPath;
  const content = opts.content;
  const localSha = opts.localSha;
  const baseSha = opts.baseSha;
  let remoteSha = localSha;

  try {
    const res = await cloudReq(base, "PUT", "/api/v1/file", {
      path: targetPath,
      content: content,
      base_sha: baseSha || undefined,
    });
    remoteSha = (res && res.sha) || localSha;
  } catch (e) {
    if (e && e.status === 409) {
      const cd = e.data || {};
      const cPath = opts.conflictCopyPath;
      let savedAs = cPath;
      if (!opts.alreadySavedConflict && !opts.syncRT.conflictSaved[cPath]) {
        try {
          const copyRes = await cloudReq(base, "PUT", "/api/v1/file", {
            path: targetPath,
            content: content,
            base_sha: baseSha || cd.current_sha,
            save_conflict_copy: true,
          });
          savedAs = (copyRes && copyRes.conflict_saved_as) || cPath;
        } catch (e2) {
          if (!e2 || e2.status !== 409) throw e2;
          await cloudReq(base, "PUT", "/api/v1/file", { path: cPath, content: content });
        }
        opts.syncRT.conflictSaved[savedAs] = 1;
      }
      return {
        conflict: {
          path: targetPath,
          savedAs: savedAs,
          remoteSha: cd.current_sha || "",
          remoteContent: cd.current_content || "",
          localSha: localSha,
        },
      };
    }
    throw e;
  }

  if (opts.prevPath && opts.prevPath !== targetPath) {
    await cloudReq(
      base,
      "DELETE",
      "/api/v1/file?path=" + encodeURIComponent(opts.prevPath) + (opts.prevSha ? "&base_sha=" + encodeURIComponent(opts.prevSha) : "")
    ).catch(function () {});
  }
  return { sha: remoteSha };
}
