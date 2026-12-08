import { SITE } from "./constants.js";
import { $, $$, esc, today, toast } from "./utils.js";
import { catOf, slugOf, pathOf, effectiveView } from "./frontmatter.js";
import { inline, renderMarkdown, proseCount, firstHeading, autoPreview, isRemoteUrl } from "./markdown.js";
import { state, allLiveDrafts, loadDraft } from "./store.js";
import { assetUrl } from "./images.js";
import { normPath, loadRemote } from "./connectors/gh-pr.js";

let _spBase = "";
let _spBaseProm = null;
let _spCards = null;
let _spCardMap = {};
let _spWikiMap = {};
let _spPageCache = {};
let _spPostShell = "";
let _spHistory = [];
let _spCurRel = "index.html";
let _spCurHash = "";
let _spPickMode = false;
let _spOverlayOn = true;
let _spBusy = false;
let _spLoadSeq = 0;
let _spBound = false;
let _spKatexProm = null;

let _spHooks = {
  openDraft: function () {},
  setView: function () {},
  hideSheet: function () {},
  syncPvSeg: function () {},
};

export function registerSitePreviewHooks(hooks) {
  _spHooks = Object.assign(_spHooks, hooks || {});
}

function indexCards(list) {
  _spCards = Array.isArray(list) ? list : [];
  _spCardMap = {};
  _spWikiMap = {};
  _spCards.forEach(function (c) {
    if (!c || !c.url) return;
    const url = String(c.url).replace(/^\/+/, "");
    _spCardMap[url] = c;
    const slug = url.replace(/^.*\//, "").replace(/\.html$/i, "");
    const noExt = url.replace(/^posts\//i, "").replace(/\.html$/i, "");
    if (slug) _spWikiMap[slug.toLowerCase()] = url;
    if (noExt) _spWikiMap[noExt.toLowerCase()] = url;
    if (c.title) _spWikiMap[String(c.title).trim().toLowerCase()] = url;
  });
}

function isCapacitorEnv() {
  return !!(window.Capacitor || (window.PilogPlatform && window.PilogPlatform.isNative));
}

export function resolveSiteBase(force) {
  if (_spBase && !force) return Promise.resolve(_spBase);
  if (_spBaseProm && !force) return _spBaseProm;
  const candidates = [];
  if (/^https?:$/.test(location.protocol) && !isCapacitorEnv()) {
    candidates.push(new URL("../", location.href).href);
  }
  const pubBase = SITE.origin.replace(/\/+$/, "") + "/";
  if (candidates.indexOf(pubBase) < 0) candidates.push(pubBase);

  _spBaseProm = (async function () {
    for (let i = 0; i < candidates.length; i++) {
      const base = candidates[i];
      try {
        const r = await window.fetch(base + SITE.index, {
          credentials: "omit",
          referrerPolicy: "no-referrer",
          cache: "no-cache",
        });
        if (!r.ok) continue;
        const j = await r.json();
        if (!Array.isArray(j)) continue;
        _spBase = base;
        indexCards(j);
        return _spBase;
      } catch (e) { /* try next */ }
    }
    _spBase = candidates[0] || pubBase;
    return _spBase;
  })();
  return _spBaseProm;
}

export function draftSiteUrl(d) {
  if (!d) return "";
  if (d.src && d.src.path) {
    return d.src.path.replace(/^blogs\//, "").replace(/\.md$/i, ".html");
  }
  return pathOf(d).replace(/^blogs\//, "").replace(/\.md$/i, ".html");
}

function resolveSiteImgUrl(raw, folder, base) {
  if (!raw) return "";
  if (isRemoteUrl(raw)) return raw;
  const local = assetUrl(raw);
  if (local) return local;
  const clean = String(raw).replace(/^\/+/, "");
  if (/^(assets|posts|img)\//.test(clean)) return base + clean;
  if (clean.indexOf("/") < 0) return base + "assets/" + encodeURIComponent(clean);
  if (folder) return base + folder.replace(/\/+$/, "") + "/" + clean;
  return base + clean;
}

function resolveSiteWikiUrl(target, overlayByUrl) {
  const clean = String(target || "").split("#")[0].trim().toLowerCase();
  if (!clean) return "";
  if (overlayByUrl) {
    const keys = Object.keys(overlayByUrl);
    for (let i = 0; i < keys.length; i++) {
      const ov = overlayByUrl[keys[i]];
      const slug = keys[i].replace(/^.*\//, "").replace(/\.html$/i, "").toLowerCase();
      if (ov.title.trim().toLowerCase() === clean || slug === clean) return keys[i];
    }
  }
  return _spWikiMap[clean] || "";
}

export function buildOverlayMap(base) {
  const map = {};
  const list = allLiveDrafts();
  list.forEach(function (d) {
    const isCur = !!(state.cur && d.id === state.cur.id);
    const hasSrc = !!(d.src && d.src.path);
    const isEdited = !!(hasSrc && d.updated > d.src.at);
    const isStaged = !!d.blogPublish;
    const hasContent = !!(d.title.trim() || d.body.trim());
    if (!isEdited && !isStaged && !(isCur && (hasContent || hasSrc))) return;

    const url = draftSiteUrl(d);
    if (!url) return;
    const folder = "posts/" + catOf(d);
    const title = d.title.trim() || firstHeading(d.body) || slugOf(d);
    const previewPlain = d.preview.trim() || autoPreview(d.body);
    const rawThumb = d.previewImage.trim() || (d.featureMode === "path" ? d.featurePath.trim() : "");
    const rawFeature = d.featureMode === "path" ? d.featurePath.trim() : (d.featureMode === "auto" ? d.previewImage.trim() : "");
    const words = proseCount(d.body);

    map[url] = {
      draft: d,
      id: d.id,
      url: url,
      repoPath: (d.src && d.src.path) || pathOf(d),
      isNew: !_spCardMap[url],
      isEdited: isEdited,
      isStaged: isStaged,
      isCurrent: isCur,
      hasSrc: hasSrc,
      title: title,
      dateStr: d.date || today(),
      tags: Array.isArray(d.tags) ? d.tags.slice() : [],
      folder: folder,
      pin: !!d.pin,
      highlight: !!d.highlight,
      draftFlag: !!d.draft,
      hiddenFlag: !!d.hidden,
      view: effectiveView(d),
      previewPlain: previewPlain,
      previewHtml: previewPlain ? inline(previewPlain, null) : "",
      thumbUrl: rawThumb ? resolveSiteImgUrl(rawThumb, folder, base) : "",
      featureUrl: rawFeature ? resolveSiteImgUrl(rawFeature, folder, base) : "",
      words: words,
      readMin: Math.max(1, Math.ceil(words / 450)),
      bodyHtml: "",
    };
  });

  Object.keys(map).forEach(function (url) {
    const ov = map[url];
    ov.bodyHtml = ov.draft.body.trim()
      ? renderMarkdown(ov.draft.body, {
          resolveImg: function (src) { return resolveSiteImgUrl(src, ov.folder, base); },
          resolveWiki: function (target) { return resolveSiteWikiUrl(target, map); },
        })
      : '<p style="color:var(--mute)">（正文为空）</p>';
  });
  return map;
}

function normSiteRel(raw, fromRel, base) {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (!trimmed || trimmed[0] === "#") return { rel: fromRel, hash: trimmed };
  let u;
  try {
    const curPage = new URL(fromRel || "index.html", base);
    u = new URL(trimmed, curPage);
  } catch (e) {
    return null;
  }
  const baseUrl = new URL(base);
  if (u.origin !== baseUrl.origin) return { external: u.href };
  if (u.pathname.indexOf(baseUrl.pathname) !== 0) return { external: u.href };
  let rel = u.pathname.slice(baseUrl.pathname.length).replace(/^\/+/, "");
  if (!rel || rel.endsWith("/")) rel += "index.html";
  if (/^write\/index\.html$/i.test(rel) || /^tools\/write\.html$/i.test(rel)) {
    const p = u.searchParams.get("path");
    return p ? { pull: normPath(p) } : { closeSite: true };
  }
  return { rel: rel, hash: u.hash || "" };
}

function isPostRel(rel) {
  return /^posts\/.+\.html$/i.test(String(rel || ""));
}

function repoPathFromRel(rel) {
  if (!isPostRel(rel)) return "";
  return "blogs/" + rel.replace(/\.html$/i, ".md");
}

function findLinkedDraftByRel(rel) {
  const rp = repoPathFromRel(rel);
  const list = allLiveDrafts();
  for (let i = 0; i < list.length; i++) {
    const d = list[i];
    if (d.src && d.src.path === rp) return d;
    if (draftSiteUrl(d) === rel) return d;
  }
  return null;
}

function rewriteRelativeUrl(val, pageUrl) {
  if (!val) return val;
  const s = String(val).trim();
  if (!s || s[0] === "#" || /^(https?:|data:|blob:|mailto:|tel:|javascript:)/i.test(s)) return val;
  try {
    return new URL(s, pageUrl).href;
  } catch (e) {
    return val;
  }
}

function buildInjectedCardHtml(ov, pickMode) {
  const segs = ov.folder.split("/").filter(Boolean);
  let acc = "";
  const folderBtns = segs.map(function (seg, idx) {
    acc = acc ? acc + "/" + seg : seg;
    return (idx ? '<span class="folder-sep">/</span>' : "") +
      '<button class="folder-part" type="button" data-folder="' + esc(acc) + '">' + esc(seg) + "</button>";
  }).join("");
  const badgeText = ov.isNew ? "本地新增" : ov.isStaged ? "待发博客" : "本地改动";
  const pickBtn = pickMode
    ? '<button type="button" class="pilog-pick-btn" data-pilog-open="' + esc(ov.id) + '">编辑</button>'
    : "";
  return '<article class="card pilog-live-edited' + (ov.isNew ? " pilog-live-new" : "") + (pickMode ? " has-pick" : "") + (ov.highlight ? " is-highlight" : "") +
    (ov.featureUrl ? " is-cover" : "") + '" data-tags="' + esc(ov.tags.join(" ")) + '" data-folder="' + esc(ov.folder) +
    '" data-date="' + esc(ov.dateStr) + '">' +
    (ov.featureUrl ? '<span class="card-cover" style="background-image:url(\'' + esc(ov.featureUrl) + '\')"></span>' : "") +
    pickBtn +
    '<a class="card-link" href="' + esc(ov.url) + '">' +
    '<div class="card-body">' +
    '<div class="card-meta"><span class="card-meta-left"><time datetime="' + esc(ov.dateStr) + '">' + esc(ov.dateStr) + "</time>" +
    (ov.pin ? '<span class="pin-badge">置顶</span>' : "") +
    '<span class="pilog-ov-badge">' + badgeText + "</span></span>" +
    (folderBtns ? '<span class="card-folder">' + folderBtns + "</span>" : "") + "</div>" +
    '<h3 class="card-title">' + esc(ov.title) + "</h3>" +
    '<div class="card-preview">' + (ov.previewHtml || '<span style="opacity:.6">（无预览文本）</span>') + "</div>" +
    '<div class="card-tags">' + ov.tags.map(function (t) {
      return '<button class="tag-chip" type="button" data-tag="' + esc(t) + '">#' + esc(t) + "</button>";
    }).join("") + "</div></div>" +
    (ov.thumbUrl && !ov.featureUrl ? '<div class="card-thumb"><img src="' + esc(ov.thumbUrl) + '" alt="" loading="lazy"></div>' : "") +
    "</a></article>";
}

function minimalPostShell(base) {
  return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>pilog</title>' +
    '<link rel="stylesheet" href="' + esc(base) + 'css/fonts.css">' +
    '<link rel="stylesheet" href="' + esc(base) + 'vendor/katex/katex.min.css">' +
    '<link rel="stylesheet" href="' + esc(base) + 'css/style.css">' +
    '</head><body>' +
    '<header class="site-header"><div class="header-row"><a class="brand" href="' + esc(base) + 'index.html">' +
    '<img class="brand-icon" src="' + esc(base) + 'img/dino-icon.png" alt="dino" width="28" height="30">' +
    '<span class="brand-name">pilog</span></a></div></header>' +
    '<main class="site-main"><article class="post"><header class="post-header">' +
    '<a class="back-link" href="' + esc(base) + 'index.html">← 返回首页</a>' +
    '<h1 class="post-title"></h1><div class="post-meta"></div></header>' +
    '<div class="post-body markdown-body"></div></article></main>' +
    '<script>window.PILOG_ROOT = ' + JSON.stringify(base) + ';<\/script>' +
    '<script defer src="' + esc(base) + 'vendor/katex/katex.min.js"><\/script>' +
    '</body></html>';
}

function buildBridgeScript(base, rel, hash, overlayMap) {
  const patchPayload = {};
  Object.keys(overlayMap).forEach(function (url) {
    const ov = overlayMap[url];
    patchPayload[url] = {
      url: url,
      title: ov.title,
      date_str: ov.dateStr,
      tags: ov.tags,
      folder: ov.folder,
      pin: ov.pin,
      highlight: ov.highlight,
      preview_html: ov.previewHtml,
      preview_plain: ov.previewPlain,
      thumb_url: ov.thumbUrl,
      feature: ov.featureUrl,
      text: ov.title + " " + ov.previewPlain,
      isNew: ov.isNew,
    };
  });
  return [
    "(function(){",
    "  var BASE = " + JSON.stringify(base) + ";",
    "  var CUR_REL = " + JSON.stringify(rel) + ";",
    "  var INIT_HASH = " + JSON.stringify(hash || "") + ";",
    "  var PATCH = " + JSON.stringify(patchPayload) + ";",
    "  if (INIT_HASH) { try { history.replaceState(null, '', INIT_HASH); } catch(e) {} }",
    "  var origFetch = window.fetch;",
    "  if (origFetch && Object.keys(PATCH).length) {",
    "    window.fetch = function(input, init) {",
    "      var u = typeof input === 'string' ? input : (input && input.url) || '';",
    "      var isCards = /data\\/cards\\.json(?:[?#]|$)/.test(u);",
    "      var isSearch = /data\\/search\\.json(?:[?#]|$)/.test(u);",
    "      if (!isCards && !isSearch) return origFetch.call(window, input, init);",
    "      return origFetch.call(window, input, init).then(function(resp) {",
    "        if (!resp || !resp.ok) return resp;",
    "        return resp.json().then(function(arr) {",
    "          if (!Array.isArray(arr)) return resp;",
    "          var seen = {};",
    "          var next = arr.map(function(item) {",
    "            var key = item && item.url ? String(item.url).replace(/^\\/+/, '') : '';",
    "            var p = PATCH[key];",
    "            if (!p) return item;",
    "            seen[key] = 1;",
    "            return Object.assign({}, item, isCards ? { title: p.title, date_str: p.date_str, tags: p.tags, folder: p.folder, pin: p.pin, highlight: p.highlight, preview_html: p.preview_html, preview_plain: p.preview_plain } : { title: p.title, tags: p.tags, text: p.text });",
    "          });",
    "          Object.keys(PATCH).forEach(function(key) {",
    "            if (seen[key]) return;",
    "            var p = PATCH[key];",
    "            if (isCards) next.unshift({ url: p.url, title: p.title, date_str: p.date_str, tags: p.tags, folder: p.folder, pin: p.pin, highlight: p.highlight, preview_html: p.preview_html, preview_plain: p.preview_plain, thumb_url: p.thumb_url, feature: p.feature });",
    "            else next.unshift({ url: p.url, title: p.title, tags: p.tags, text: p.text });",
    "          });",
    "          return new Response(JSON.stringify(next), { status: 200, headers: { 'Content-Type': 'application/json' } });",
    "        }).catch(function() { return resp; });",
    "      });",
    "    };",
    "  }",
    "  function renderOverlayMath() {",
    "    if (!window.katex) return false;",
    "    var nodes = document.querySelectorAll('.math[data-tex], .math-block[data-tex]');",
    "    for (var i = 0; i < nodes.length; i++) {",
    "      var el = nodes[i];",
    "      if (el.dataset.katexDone) continue;",
    "      try { window.katex.render(el.dataset.tex, el, { displayMode: el.dataset.display === '1' || el.classList.contains('math-block'), throwOnError: false }); el.dataset.katexDone = '1'; } catch(e) {}",
    "    }",
    "    return true;",
    "  }",
    "  var ktTries = 0;",
    "  function waitKatex() {",
    "    if (renderOverlayMath() || ++ktTries > 40) return;",
    "    setTimeout(waitKatex, 120);",
    "  }",
    "  function scrollToPost() {",
    "    if (INIT_HASH || !/^posts\\//.test(CUR_REL)) return;",
    "    var p = document.querySelector('article.post');",
    "    if (p) p.scrollIntoView({ behavior: 'auto', block: 'start' });",
    "  }",
    "  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function() { waitKatex(); scrollToPost(); });",
    "  else { waitKatex(); scrollToPost(); }",
    "  window.addEventListener('load', function() { renderOverlayMath(); scrollToPost(); });",
    "  window.addEventListener('message', function(e) {",
    "    var d = e.data || {};",
    "    if (d.type === 'pilog-theme' && (d.theme === 'dark' || d.theme === 'light')) {",
    "      document.documentElement.dataset.theme = d.theme;",
    "    }",
    "  });",
    "  document.addEventListener('click', function(e) {",
    "    var pick = e.target.closest('[data-pilog-pull],[data-pilog-open]');",
    "    if (pick) {",
    "      e.preventDefault(); e.stopPropagation();",
    "      if (pick.dataset.pilogOpen) window.parent.postMessage({ type: 'pilog-site', action: 'open-draft', id: pick.dataset.pilogOpen }, '*');",
    "      else window.parent.postMessage({ type: 'pilog-site', action: 'pull', path: pick.dataset.pilogPull }, '*');",
    "      return;",
    "    }",
    "    if (e.target.closest('.folder-part, .tag-chip[type=button]')) return;",
    "    var a = e.target.closest('a[href]');",
    "    if (!a) return;",
    "    var raw = a.getAttribute('href') || '';",
    "    if (!raw || raw === '#') { e.preventDefault(); return; }",
    "    if (raw[0] === '#') {",
    "      if (/^#(tag|folder|view)=/.test(raw)) return;",
    "      e.preventDefault();",
    "      var target = document.getElementById(decodeURIComponent(raw.slice(1)));",
    "      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });",
    "      return;",
    "    }",
    "    e.preventDefault();",
    "    window.parent.postMessage({ type: 'pilog-site', action: 'link', href: raw, from: CUR_REL }, '*');",
    "  }, true);",
    "})();",
  ].join("\n");
}

function buildSiteSrcdoc(rawHtml, rel, base, overlayMap, opts) {
  opts = opts || {};
  const pageUrl = new URL(rel, base).href;
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml, "text/html");

  const theme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  doc.documentElement.dataset.theme = theme;

  // Strip third-party scripts/comments that aren't needed in offline/sandboxed preview
  Array.prototype.slice.call(doc.querySelectorAll("script")).forEach(function (sc) {
    const src = sc.getAttribute("src") || "";
    const txt = sc.textContent || "";
    if (/googletagmanager|google-analytics|giscus\.app/i.test(src) || /gtag\(|giscus/i.test(txt)) {
      sc.remove();
      return;
    }
    if (/PILOG_ROOT\s*=/.test(txt)) {
      sc.textContent = txt.replace(/window\.PILOG_ROOT\s*=\s*[^;]+;/, "window.PILOG_ROOT = " + JSON.stringify(base) + ";");
    }
    if (src) sc.setAttribute("src", rewriteRelativeUrl(src, pageUrl));
  });
  const comments = doc.querySelector(".post-comments");
  if (comments) comments.remove();
  const dino = doc.querySelector(".dino-widget");
  if (dino) dino.remove();

  // Rewrite relative asset URLs so base-uri 'none' CSP remains intact
  doc.querySelectorAll("link[href]").forEach(function (el) {
    el.setAttribute("href", rewriteRelativeUrl(el.getAttribute("href"), pageUrl));
  });
  doc.querySelectorAll("img[src], source[src], iframe[src]").forEach(function (el) {
    el.setAttribute("src", rewriteRelativeUrl(el.getAttribute("src"), pageUrl));
  });
  doc.querySelectorAll("[style]").forEach(function (el) {
    const st = el.getAttribute("style") || "";
    if (st.indexOf("url(") < 0) return;
    el.setAttribute("style", st.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, function (m, q, u) {
      return "url('" + rewriteRelativeUrl(u, pageUrl) + "')";
    }));
  });

  // Apply live draft overlays to homepage / paginated grid + tree
  const grid = doc.getElementById("card-grid");
  const activeOverlays = opts.overlayOn ? overlayMap : {};
  const seenCardUrls = {};
  if (grid) {
    Array.prototype.slice.call(grid.querySelectorAll("article.card")).forEach(function (card) {
      const a = card.querySelector("a.card-link");
      if (!a) return;
      const parsed = normSiteRel(a.getAttribute("href"), rel, base);
      if (!parsed || !parsed.rel || !isPostRel(parsed.rel)) return;
      const postUrl = parsed.rel;
      seenCardUrls[postUrl] = 1;
      const ov = activeOverlays[postUrl];
      if (ov) {
        card.classList.add("pilog-live-edited");
        card.classList.toggle("is-highlight", !!ov.highlight);
        card.dataset.date = ov.dateStr;
        card.dataset.tags = ov.tags.join(" ");
        card.dataset.folder = ov.folder;
        const tEl = card.querySelector(".card-title");
        if (tEl) tEl.textContent = ov.title;
        const tm = card.querySelector("time");
        if (tm) { tm.textContent = ov.dateStr; tm.setAttribute("datetime", ov.dateStr); }
        const preEl = card.querySelector(".card-preview");
        if (preEl) preEl.innerHTML = ov.previewHtml || "";
        const tagsEl = card.querySelector(".card-tags");
        if (tagsEl) {
          tagsEl.innerHTML = ov.tags.map(function (t) {
            return '<button class="tag-chip" type="button" data-tag="' + esc(t) + '">#' + esc(t) + "</button>";
          }).join("");
        }
        const metaL = card.querySelector(".card-meta-left");
        if (metaL && !metaL.querySelector(".pilog-ov-badge")) {
          const b = doc.createElement("span");
          b.className = "pilog-ov-badge";
          b.textContent = ov.isStaged ? "待发博客" : "本地改动";
          metaL.appendChild(b);
        }
        if (ov.thumbUrl && !ov.featureUrl) {
          let th = card.querySelector(".card-thumb");
          if (!th) {
            th = doc.createElement("div");
            th.className = "card-thumb";
            a.appendChild(th);
          }
          th.innerHTML = '<img src="' + esc(ov.thumbUrl) + '" alt="" loading="lazy">';
        }
      }
      if (opts.pickMode) {
        const linked = findLinkedDraftByRel(postUrl);
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = "pilog-pick-btn";
        if (linked) {
          btn.dataset.pilogOpen = linked.id;
          btn.textContent = "编辑";
        } else {
          btn.dataset.pilogPull = repoPathFromRel(postUrl);
          btn.textContent = "拉取";
        }
        card.classList.add("has-pick");
        card.insertBefore(btn, card.firstChild);
      }
    });

    if (rel === "index.html" && opts.overlayOn) {
      const newHtml = Object.keys(activeOverlays)
        .filter(function (u) { return activeOverlays[u].isNew && !seenCardUrls[u]; })
        .map(function (u) { return buildInjectedCardHtml(activeOverlays[u], opts.pickMode); })
        .join("");
      if (newHtml) grid.insertAdjacentHTML("afterbegin", newHtml);
    }
  }

  const tree = doc.getElementById("tree-root");
  if (tree) {
    Array.prototype.slice.call(tree.querySelectorAll("li.tree-file")).forEach(function (li) {
      const a = li.querySelector("a.tree-row");
      if (!a) return;
      const parsed = normSiteRel(a.getAttribute("href"), rel, base);
      if (!parsed || !parsed.rel || !isPostRel(parsed.rel)) return;
      const ov = activeOverlays[parsed.rel];
      if (ov) {
        li.classList.add("pilog-live-edited");
        const nm = a.querySelector(".tree-name");
        if (nm) nm.textContent = ov.title;
        const dt = a.querySelector(".tree-date");
        if (dt) dt.textContent = ov.dateStr;
        if (!a.querySelector(".pilog-ov-tag")) {
          const sp = doc.createElement("span");
          sp.className = "pilog-ov-tag";
          sp.textContent = ov.isStaged ? "待发" : "已改";
          a.appendChild(sp);
        }
      }
    });
    if (opts.overlayOn) {
      Object.keys(activeOverlays).forEach(function (u) {
        const ov = activeOverlays[u];
        if (!ov.isNew) return;
        const li = doc.createElement("li");
        li.className = "tree-file pilog-live-edited";
        li.innerHTML = '<a class="tree-row" href="' + esc(ov.url) + '"><span class="tree-toggle tree-toggle-empty"></span>' +
          '<span class="tree-name">' + esc(ov.title) + '</span><span class="pilog-ov-tag">新增</span>' +
          '<span class="tree-date">' + esc(ov.dateStr) + "</span></a>";
        tree.insertBefore(li, tree.firstChild);
      });
    }
  }

  // Apply live draft overlay to an article page
  const postEl = doc.querySelector("article.post");
  if (postEl && isPostRel(rel) && opts.overlayOn && activeOverlays[rel]) {
    const ov = activeOverlays[rel];
    postEl.classList.add("pilog-live-post-edited");
    postEl.classList.toggle("is-book", ov.view === "book");
    postEl.classList.toggle("is-compare", ov.view === "compare");
    const h1 = postEl.querySelector(".post-title");
    if (h1) h1.textContent = ov.title;
    const meta = postEl.querySelector(".post-meta");
    if (meta) {
      meta.innerHTML = '<time datetime="' + esc(ov.dateStr) + '">' + esc(ov.dateStr) + "</time>" +
        '<span class="post-stats">' + ov.words + " 字 · 约 " + ov.readMin + " 分钟</span>" +
        ov.tags.map(function (t) {
          return '<a class="tag-chip" href="' + esc(base) + 'index.html#tag=' + encodeURIComponent(t) + '">#' + esc(t) + "</a>";
        }).join("") +
        '<span class="post-folder">▣ ' + esc(ov.folder) + "</span>" +
        '<span class="pilog-ov-badge">' + (ov.isNew ? "本地新增预览" : ov.isStaged ? "待发博客预览" : "本地改动预览") + "</span>";
    }
    const existingHero = postEl.querySelector(".post-hero");
    if (ov.featureUrl) {
      if (existingHero) {
        existingHero.innerHTML = '<img class="post-hero-img" src="' + esc(ov.featureUrl) + '" alt="">';
      } else {
        const hdr = postEl.querySelector(".post-header");
        const hero = doc.createElement("div");
        hero.className = "post-hero";
        hero.innerHTML = '<img class="post-hero-img" src="' + esc(ov.featureUrl) + '" alt="">';
        if (hdr && hdr.parentNode) hdr.parentNode.insertBefore(hero, hdr.nextSibling);
      }
    }
    const bodyEl = postEl.querySelector(".post-body");
    if (bodyEl) bodyEl.innerHTML = ov.bodyHtml;
  }

  // Inject bridge styles & script
  const bridgeCss = doc.createElement("style");
  bridgeCss.textContent = [
    ".pilog-live-edited { position: relative; outline: 2px dashed var(--accent, #1a73e8); outline-offset: 2px; }",
    ".pilog-ov-badge { display: inline-flex; align-items: center; padding: 1px 6px; margin-left: 4px; background: #fbbc04; color: #202124; font: 700 10px/1.4 monospace; letter-spacing: .04em; vertical-align: middle; }",
    ".pilog-ov-tag { margin-left: 6px; padding: 1px 5px; background: #fbbc04; color: #202124; font: 700 10px/1.3 monospace; flex: none; }",
    ".card { position: relative; }",
    ".card.has-pick .card-meta { padding-right: 58px; }",
    ".pilog-pick-btn { position: absolute; top: 8px; right: 8px; z-index: 5; padding: 4px 10px; border: 2px solid var(--ink, #3c4043); background: var(--paper, #f7f7f7); color: var(--ink, #3c4043); font: 700 11px/1.2 monospace; box-shadow: 2px 2px 0 rgba(0,0,0,.15); cursor: pointer; }",
    ".pilog-pick-btn:active { background: var(--ink, #3c4043); color: var(--paper, #f7f7f7); }",
    ".post-body .math-block { margin: 1em 0; overflow-x: auto; text-align: center; }",
  ].join("\n");
  if (doc.head) doc.head.appendChild(bridgeCss);

  const bridgeJs = doc.createElement("script");
  bridgeJs.textContent = buildBridgeScript(base, rel, opts.hash || "", activeOverlays);
  if (doc.body) doc.body.appendChild(bridgeJs);

  return "<!DOCTYPE html>\n" + doc.documentElement.outerHTML;
}

function renderSiteToolbar(overlayMap) {
  const backBtn = $("#site-back");
  if (backBtn) backBtn.disabled = _spHistory.length === 0;
  const locEl = $("#site-loc");
  if (locEl) locEl.textContent = _spCurRel === "index.html" ? "" : _spCurRel.replace(/^posts\//, "").replace(/\.html$/i, "");

  const ovBtn = $("#site-overlay-btn");
  const ovCount = Object.keys(overlayMap || {}).length;
  if (ovBtn) {
    ovBtn.setAttribute("aria-pressed", String(_spOverlayOn));
    ovBtn.textContent = ovCount ? ("改动 " + ovCount) : "改动";
  }

  const pullBtn = $("#site-pull-btn");
  if (pullBtn) {
    if (isPostRel(_spCurRel)) {
      const linked = findLinkedDraftByRel(_spCurRel);
      pullBtn.hidden = false;
      if (linked) {
        pullBtn.textContent = "去写作";
        pullBtn.dataset.act = "open";
        pullBtn.dataset.id = linked.id;
        pullBtn.dataset.path = "";
      } else {
        pullBtn.textContent = "拉取编辑";
        pullBtn.dataset.act = "pull";
        pullBtn.dataset.id = "";
        pullBtn.dataset.path = repoPathFromRel(_spCurRel);
      }
    } else {
      pullBtn.hidden = true;
    }
  }

  const strip = $("#site-strip");
  if (strip) {
    const items = [];
    if (_spPickMode) {
      items.push('<span class="site-strip-lbl">点选文章拉取</span>');
      items.push('<button type="button" class="site-chip" data-sp-exit-pick>退出</button>');
    }
    Object.keys(overlayMap || {}).forEach(function (u) {
      const ov = overlayMap[u];
      const active = u === _spCurRel ? " is-active" : "";
      const tag = ov.isNew ? "新增" : ov.isStaged ? "待发" : "已改";
      items.push('<button type="button" class="site-chip' + active + '" data-sp-jump="' + esc(u) + '">' +
        '<b>' + tag + '</b> ' + esc(ov.title.slice(0, 14)) + "</button>");
    });
    strip.hidden = !items.length;
    strip.innerHTML = items.join("");
  }
}

export async function navigateSite(rel, opts) {
  opts = opts || {};
  const frame = $("#site-frame");
  const loading = $("#site-loading");
  const errBox = $("#site-err");
  if (!frame) return;

  const targetRel = (rel || "index.html").replace(/^\/+/, "");
  const seq = ++_spLoadSeq;
  _spBusy = true;
  if (loading) loading.hidden = false;
  if (errBox) errBox.hidden = true;

  if (!opts.replace && _spCurRel && _spCurRel !== targetRel) {
    _spHistory.push({ rel: _spCurRel, hash: _spCurHash });
    if (_spHistory.length > 30) _spHistory.shift();
  }
  _spCurRel = targetRel;
  _spCurHash = opts.hash || "";

  const base = await resolveSiteBase(!!opts.force);
  if (seq !== _spLoadSeq) return;
  const overlayMap = buildOverlayMap(base);
  renderSiteToolbar(overlayMap);

  try {
    let rawHtml = !opts.force ? _spPageCache[base + targetRel] : "";
    if (!rawHtml) {
      const r = await window.fetch(base + targetRel, {
        credentials: "omit",
        referrerPolicy: "no-referrer",
        cache: opts.force ? "no-cache" : "default",
      });
      if (r.ok) {
        rawHtml = await r.text();
        _spPageCache[base + targetRel] = rawHtml;
        if (isPostRel(targetRel) && !_spPostShell) _spPostShell = rawHtml;
      } else if (r.status === 404 && overlayMap[targetRel]) {
        if (!_spPostShell && _spCards && _spCards[0] && _spCards[0].url) {
          try {
            const sr = await window.fetch(base + _spCards[0].url, { credentials: "omit", referrerPolicy: "no-referrer" });
            if (sr.ok) _spPostShell = await sr.text();
          } catch (e) { /* use minimal shell */ }
        }
        rawHtml = _spPostShell || minimalPostShell(base);
      } else {
        throw new Error("HTTP " + r.status);
      }
    }
    if (seq !== _spLoadSeq) return;
    frame.srcdoc = buildSiteSrcdoc(rawHtml, targetRel, base, overlayMap, {
      overlayOn: _spOverlayOn,
      pickMode: _spPickMode,
      hash: _spCurHash,
    });
  } catch (e) {
    if (seq !== _spLoadSeq) return;
    if (errBox) {
      errBox.hidden = false;
      errBox.innerHTML = '<div class="pub-box is-err"><div class="h">无法加载 Pilog 站点</div>' +
        '<div class="b"><p>请确认网络可用（' + esc(String(e && e.message || e)) + '）。</p>' +
        '<button class="pbtn primary compact" type="button" id="site-retry">重试</button></div></div>';
      const retry = $("#site-retry", errBox);
      if (retry) retry.addEventListener("click", function () { navigateSite(targetRel, { replace: true, force: true }); });
    }
  } finally {
    if (seq === _spLoadSeq) {
      _spBusy = false;
      if (loading) loading.hidden = true;
    }
  }
}

export function refreshSitePreview() {
  if (state.prefs.pv !== "site") return;
  const appEl = $("#app");
  if (!appEl || appEl.dataset.view !== "preview") return;
  navigateSite(_spCurRel || "index.html", { replace: true });
}

export function openSitePreview(opts) {
  opts = opts || {};
  _spPickMode = !!opts.pickMode;
  state.prefs.pv = "site";
  _spHooks.syncPvSeg();
  _spHooks.hideSheet(false);
  _spHooks.setView("preview");
  const startRel = opts.rel || (opts.currentDraft && state.cur ? draftSiteUrl(state.cur) : "index.html");
  navigateSite(startRel, { replace: true });
}

export function syncSitePreviewTheme() {
  const frame = $("#site-frame");
  if (!frame || !frame.contentWindow) return;
  const theme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  try {
    frame.contentWindow.postMessage({ type: "pilog-theme", theme: theme }, "*");
  } catch (e) { /* ignore */ }
}

export function renderMathIn(container) {
  if (!container) return;
  const nodes = $$(".math[data-tex], .math-block[data-tex]", container);
  if (!nodes.length) return;
  function run() {
    if (!window.katex) return;
    nodes.forEach(function (el) {
      if (el.dataset.katexDone) return;
      try {
        window.katex.render(el.dataset.tex, el, {
          displayMode: el.dataset.display === "1" || el.classList.contains("math-block"),
          throwOnError: false,
        });
        el.dataset.katexDone = "1";
      } catch (e) { /* keep raw fallback */ }
    });
  }
  if (window.katex) { run(); return; }
  if (!_spKatexProm) {
    _spKatexProm = resolveSiteBase().then(function (base) {
      return new Promise(function (resolve) {
        if (!document.querySelector('link[data-pilog-katex]')) {
          const lk = document.createElement("link");
          lk.rel = "stylesheet";
          lk.href = base + "vendor/katex/katex.min.css";
          lk.dataset.pilogKatex = "1";
          document.head.appendChild(lk);
        }
        const sc = document.createElement("script");
        sc.src = base + "vendor/katex/katex.min.js";
        sc.async = true;
        sc.onload = function () { resolve(true); };
        sc.onerror = function () { resolve(false); };
        document.head.appendChild(sc);
      });
    });
  }
  _spKatexProm.then(function (ok) { if (ok) run(); });
}

export function bindSitePreview() {
  if (_spBound) return;
  _spBound = true;

  $("#site-back").addEventListener("click", function () {
    const prev = _spHistory.pop();
    if (prev) navigateSite(prev.rel, { replace: true, hash: prev.hash });
  });
  $("#site-home").addEventListener("click", function () {
    navigateSite("index.html");
  });
  $("#site-cur-btn").addEventListener("click", function () {
    if (!state.cur) return;
    navigateSite(draftSiteUrl(state.cur));
  });
  $("#site-overlay-btn").addEventListener("click", function () {
    _spOverlayOn = !_spOverlayOn;
    navigateSite(_spCurRel, { replace: true });
    toast(_spOverlayOn ? "已开启本地改动叠加预览" : "已切换为线上原貌");
  });
  $("#site-pull-btn").addEventListener("click", function () {
    const act = this.dataset.act;
    if (act === "open" && this.dataset.id) {
      const d = loadDraft(this.dataset.id);
      if (d) {
        _spPickMode = false;
        _spHooks.openDraft(d, true);
        _spHooks.setView("write");
      }
      return;
    }
    if (act === "pull" && this.dataset.path) {
      _spPickMode = false;
      loadRemote(this.dataset.path, { picked: true });
    }
  });
  $("#site-strip").addEventListener("click", function (e) {
    if (e.target.closest("[data-sp-exit-pick]")) {
      _spPickMode = false;
      navigateSite(_spCurRel, { replace: true });
      return;
    }
    const j = e.target.closest("[data-sp-jump]");
    if (j) navigateSite(j.dataset.spJump);
  });

  window.addEventListener("message", function (e) {
    const d = e.data || {};
    if (d.type !== "pilog-site") return;
    if (d.action === "pull" && d.path) {
      _spPickMode = false;
      loadRemote(d.path, { picked: true });
      return;
    }
    if (d.action === "open-draft" && d.id) {
      const dr = loadDraft(d.id);
      if (dr) {
        _spPickMode = false;
        _spHooks.openDraft(dr, true);
        _spHooks.setView("write");
      }
      return;
    }
    if (d.action === "close-site") {
      _spHooks.setView("write");
      return;
    }
    if (d.action === "link" && d.href) {
      resolveSiteBase().then(function (base) {
        const res = normSiteRel(d.href, d.from || _spCurRel, base);
        if (!res) return;
        if (res.pull) {
          _spPickMode = false;
          loadRemote(res.pull, { picked: true });
        } else if (res.closeSite) {
          _spHooks.setView("write");
        } else if (res.external) {
          window.open(res.external, "_blank", "noopener,noreferrer");
        } else if (res.rel) {
          navigateSite(res.rel, { hash: res.hash });
        }
      });
    }
  });
}

export function getSitePreviewState() {
  return {
    base: _spBase,
    rel: _spCurRel,
    pickMode: _spPickMode,
    overlayOn: _spOverlayOn,
    busy: _spBusy,
  };
}
