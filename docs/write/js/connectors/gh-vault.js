import { b64utf8, unb64utf8, blobB64, gitBlobSha1 } from "../utils.js";
import { tok, tokState, encPath, ghReq, GhError } from "./credentials.js";

export function cleanVaultDir(s) {
  return String(s || "").trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")
    .split("/").filter(function (p) { return p && p !== "." && p !== ".."; }).join("/");
}

export function ghVaultConfigured(cfg) {
  return !!(
    cfg &&
    cfg.mode === "github" &&
    /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test((cfg.ghRepo || "").trim()) &&
    !!tok.get() &&
    !tokState.bad
  );
}

export function vaultGhReq(repoSlug, method, subpath, data, anon) {
  const repo = String(repoSlug || "").trim();
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    return Promise.reject(new GhError(-1, "仓库格式应为 owner/repo"));
  }
  return ghReq(method, "/repos/" + repo + subpath, data, anon);
}

export function vaultGhMaybe(repoSlug, subpath) {
  return vaultGhReq(repoSlug, "GET", subpath, null).catch(function (e) {
    if (e.status === 404) return null;
    throw e;
  });
}

export function ghVaultPing(repoSlug) {
  return vaultGhReq(repoSlug, "GET", "");
}

export async function ghVaultPullTree(repoSlug, branch, dir) {
  const br = branch || "main";
  const prefix = cleanVaultDir(dir);
  const gt = await vaultGhReq(repoSlug, "GET", "/git/trees/" + encodeURIComponent(br) + "?recursive=1");
  return ((gt && gt.tree) || []).filter(function (n) {
    if (n.type !== "blob" || !/\.md$/i.test(n.path)) return false;
    if (prefix && n.path.indexOf(prefix + "/") !== 0) return false;
    return !n.path.split("/").some(function (seg) { return seg[0] === "."; });
  }).map(function (n) {
    return { path: n.path, title: n.path.split("/").pop(), view: "", sha: n.sha };
  });
}

export async function ghVaultPullFile(repoSlug, branch, relPath) {
  const got = await vaultGhReq(repoSlug, "GET", "/contents/" + encPath(relPath) + "?ref=" + encodeURIComponent(branch || "main"));
  return { content: unb64utf8(got.content || ""), sha: got.sha || "" };
}

export async function ghVaultUploadAssets(repoSlug, branch, dir, pics) {
  const br = branch || "main";
  const prefix = cleanVaultDir(dir);
  for (let j = 0; j < pics.length; j++) {
    const rp = pics[j];
    const path = (prefix ? prefix + "/" : "") + "assets/" + rp.name;
    const bytes = new Uint8Array(await rp.blob.arrayBuffer());
    const gsha = await gitBlobSha1(bytes);
    const ex = await vaultGhMaybe(repoSlug, "/contents/" + encPath(path) + "?ref=" + encodeURIComponent(br));
    if (ex && ex.sha === gsha) continue;
    await vaultGhReq(repoSlug, "PUT", "/contents/" + encPath(path), {
      message: "asset: " + rp.name,
      content: await blobB64(rp.blob),
      branch: br,
      sha: ex ? ex.sha : undefined,
    });
  }
}

export async function ghVaultPushFile(repoSlug, branch, opts) {
  const br = branch || "main";
  const refQ = "?ref=" + encodeURIComponent(br);
  const targetPath = opts.targetPath;
  const content = opts.content;
  const localSha = opts.localSha;
  const baseSha = opts.baseSha;
  let remoteSha = localSha;

  const ex = await vaultGhMaybe(repoSlug, "/contents/" + encPath(targetPath) + refQ);
  if (ex && ex.sha === localSha) {
    remoteSha = ex.sha;
  } else if (!opts.forceOverwrite && ex && ex.sha !== baseSha) {
    const gcPath = opts.conflictCopyPath;
    if (!opts.alreadySavedConflict && !opts.syncRT.conflictSaved[gcPath]) {
      const exCopy = await vaultGhMaybe(repoSlug, "/contents/" + encPath(gcPath) + refQ);
      if (!exCopy) {
        await vaultGhReq(repoSlug, "PUT", "/contents/" + encPath(gcPath), {
          message: "sync: conflict copy " + targetPath,
          content: b64utf8(content),
          branch: br,
        });
      }
      opts.syncRT.conflictSaved[gcPath] = 1;
    }
    return {
      conflict: {
        path: targetPath,
        savedAs: gcPath,
        remoteSha: ex.sha,
        remoteContent: ex.content ? unb64utf8(ex.content) : "",
        localSha: localSha,
      },
    };
  } else {
    const putRes = await vaultGhReq(repoSlug, "PUT", "/contents/" + encPath(targetPath), {
      message: "sync: " + targetPath,
      content: b64utf8(content),
      branch: br,
      sha: ex ? ex.sha : undefined,
    });
    remoteSha = (putRes && putRes.content && putRes.content.sha) || localSha;
  }

  if (opts.prevPath && opts.prevPath !== targetPath) {
    const oldEx = await vaultGhMaybe(repoSlug, "/contents/" + encPath(opts.prevPath) + refQ);
    if (oldEx && oldEx.sha) {
      await vaultGhReq(repoSlug, "DELETE", "/contents/" + encPath(opts.prevPath), {
        message: "sync: move cleanup " + opts.prevPath,
        sha: oldEx.sha,
        branch: br,
      }).catch(function () {});
    }
  }
  return { sha: remoteSha };
}
