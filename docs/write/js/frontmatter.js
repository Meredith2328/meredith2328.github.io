import { KNOWN_FM } from "./constants.js";
import { today, nowHM, uid } from "./utils.js";

let _draftPoolProvider = null;
let _defaultCatProvider = function () { return "toy"; };

export function registerFrontmatterHooks(hooks) {
  if (hooks && hooks.draftPool) _draftPoolProvider = hooks.draftPool;
  if (hooks && hooks.defaultCat) _defaultCatProvider = hooks.defaultCat;
}

export function cleanSlug(s) {
  return String(s || "").trim().replace(/\.md$/i, "").replace(/[\\/:*?"<>|#%\s]+/g, "-")
    .replace(/-{2,}/g, "-").replace(/^[-.]+|-+$/g, "");
}

export function cleanCat(s) {
  return String(s || "").trim().replace(/\\/g, "/").replace(/^\/*(blogs\/)?(posts\/)?/, "")
    .replace(/\/+/g, "/").replace(/^\/|\/$/g, "").replace(/[:*?"<>|]/g, "");
}

export function datedSlug(d) {
  return "post-" + (d.date || today()).replace(/-/g, "") + (d.filenameSuffix ? "-" + d.filenameSuffix : "");
}

export function autoSlug(d) {
  const ascii = (d.title || "").normalize("NFKD").replace(/[^\w\s-]/g, " ").trim().toLowerCase()
    .split(/[\s_]+/).filter(Boolean).slice(0, 6).join("-");
  return ascii.length >= 3 ? cleanSlug(ascii) : datedSlug(d);
}

export function slugOf(d) {
  return cleanSlug(d.slug) || (d.filenameSuffix ? datedSlug(d) : autoSlug(d));
}

export function catOf(d) {
  return cleanCat(d.category) || "toy";
}

export function srcOf(d) {
  return d.src && catOf(d) === d.src.cat && slugOf(d) === d.src.slug ? d.src : null;
}

export function pathOf(d) {
  const s = srcOf(d);
  return s ? s.path : "blogs/posts/" + catOf(d) + "/" + slugOf(d) + ".md";
}

export function newFilenameSuffix() {
  const used = new Set();
  function reserve(d) {
    if (!d) return;
    if (d.filenameSuffix) used.add(d.filenameSuffix);
    const match = /^post-\d{8}-(\d{6})$/.exec(slugOf(d));
    if (match) used.add(match[1]);
  }
  const pool = _draftPoolProvider ? _draftPoolProvider() : [];
  pool.forEach(reserve);
  if (used.size >= 1000000) throw new Error("六位文件名编号已用完");
  let number = crypto.getRandomValues(new Uint32Array(1))[0] % 1000000;
  let suffix = ("000000" + number).slice(-6);
  while (used.has(suffix)) {
    number = (number + 1) % 1000000;
    suffix = ("000000" + number).slice(-6);
  }
  return suffix;
}

/* Local drafts ALWAYS default to blogPublish: false so personal notes and Vault
   files never publish to the blog until explicitly checked & diff-confirmed. */
export function blankDraft(forStoredDraft) {
  return {
    id: uid(),
    created: Date.now(),
    updated: Date.now(),
    exported: 0,
    title: "",
    body: "",
    category: _defaultCatProvider() || "toy",
    slug: "",
    filenameSuffix: forStoredDraft ? "" : newFilenameSuffix(),
    date: today(),
    time: nowHM(),
    sec: "",
    tags: [],
    preview: "",
    draft: false,
    blogPublish: false,
    previewImage: "",
    featureMode: "off",
    featurePath: "",
    pin: false,
    highlight: false,
    hidden: false,
    order: "",
    chapters: "",
    view: "",
    extra: "",
    caret: 0,
    pub: null,
    src: null,
    vault: null,
    pinned: false,
    archived: false,
    sortRank: forStoredDraft ? null : -Date.now(),
  };
}

export function yq(v) {
  const s = String(v);
  if (s === "") return '""';
  const risky = /^[\s\-?:,\[\]{}#&*!|>'"%@`~=]/.test(s) || /:(\s|$)/.test(s) || /\s#/.test(s) ||
    /[\n\r\t\u2028\u2029]/.test(s) || /\s$/.test(s) ||
    /^(true|false|yes|no|on|off|null|y|n)$/i.test(s) ||
    /^[-+]?(\.\d+|\d[\d_]*(\.\d*)?)([eE][-+]?\d+)?$/.test(s) || /^\d{4}-\d\d-\d\d/.test(s) ||
    /^0[xob]/i.test(s);
  return risky ? JSON.stringify(s) : s;
}

export function fmLines(d) {
  let L = [];
  if (d.title.trim()) L.push("title: " + yq(d.title.trim()));
  if (d.date) L.push("date: " + d.date + (d.time ? " " + d.time.slice(0, 5) + ":" + (d.sec || "00") : ""));
  if (d.tags.length) {
    L.push("tags:");
    d.tags.forEach(function (t) { L.push("- " + yq(t)); });
  }
  if (d.preview.trim()) L.push("preview: " + yq(d.preview.trim()));
  if (d.previewImage.trim()) L.push("preview_image: " + yq(d.previewImage.trim()));
  if (d.featureMode === "on") L.push("feature: true");
  if (d.featureMode === "path" && d.featurePath.trim()) L.push("feature: " + yq(d.featurePath.trim()));
  if (d.pin) L.push("pin: true");
  if (d.highlight) L.push("highlight: true");
  if (d.hidden) L.push("hidden: true");
  const o = parseFloat(d.order);
  if (String(d.order).trim() && isFinite(o)) L.push("order: " + o);
  const c = parseInt(d.chapters, 10);
  if (c > 0) L.push("chapters_per_page: " + c);
  if (d.view && d.view !== "auto") L.push("view: " + yq(d.view));
  if (d.draft) L.push("draft: true");
  const extra = d.extra.replace(/\s+$/, "");
  if (extra) L = L.concat(extra.split("\n"));
  return L;
}

export function buildFile(d) {
  const b = d.body.replace(/\r\n?/g, "\n").replace(/\s+$/, "");
  const s = d.src;
  const raw = !!s && s.fm === fmLines(d).join("\n");
  const head = raw ? s.head : "---\n" + fmLines(d).join("\n") + "\n---\n";
  const sep = s && (raw || s.sep) ? s.sep : "\n";
  return head + sep + (b ? b + (s ? s.tail : "\n") : "");
}

export function yScalar(v) {
  v = v.trim();
  if (!v) return "";
  if (v[0] === '"') {
    try { return JSON.parse(v); } catch (e) { return v.slice(1, -1); }
  }
  if (v[0] === "'") return v.slice(1, v.lastIndexOf("'")).replace(/''/g, "'");
  v = v.replace(/\s+#.*$/, "");
  if (/^\[.*\]$/.test(v)) {
    return v.slice(1, -1).split(",").map(yScalar).filter(function (x) { return x !== ""; });
  }
  if (/^(true|yes|on)$/i.test(v)) return true;
  if (/^(false|no|off)$/i.test(v)) return false;
  return v;
}

export function parseFile(text, name) {
  text = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const d = blankDraft();
  d.time = "";
  const m = text.match(/^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
  const bodyText = m ? text.slice(m[0].length) : text;
  d.body = bodyText.replace(/^\n+/, "");
  d.slug = cleanSlug((name || "").replace(/\.(md|markdown|txt)$/i, ""));
  if (!m) return d;
  const entries = [];
  let e = null;
  m[1].split("\n").forEach(function (line) {
    const k = line.match(/^([A-Za-z_][\w-]*)\s*:(.*)$/);
    if (k) {
      e = { key: k[1], val: k[2], raw: [line], items: [] };
      entries.push(e);
      return;
    }
    if (!e) return;
    e.raw.push(line);
    const it = line.match(/^\s*-\s+(.*)$/);
    if (it) e.items.push(yScalar(it[1]));
  });
  let extra = [];
  entries.forEach(function (en) {
    const v = en.items.length && !en.val.trim() ? en.items : yScalar(en.val);
    switch (KNOWN_FM.indexOf(en.key) >= 0 ? en.key : "") {
      case "title":
        d.title = String(v);
        break;
      case "date": {
        const dm = String(v).match(/^(\d{4}-\d\d-\d\d)(?:[ T](\d\d:\d\d)(?::(\d\d))?)?/);
        if (dm) { d.date = dm[1]; d.time = dm[2] || ""; d.sec = dm[3] || ""; }
        else extra = extra.concat(en.raw);
        break;
      }
      case "tags":
        d.tags = (Array.isArray(v) ? v : String(v).split(",")).map(function (t) { return String(t).trim(); }).filter(Boolean);
        break;
      case "preview":
        d.preview = String(v);
        break;
      case "preview_image":
        d.previewImage = String(v);
        break;
      case "feature":
        if (v === true) d.featureMode = "on";
        else if (v && v !== false) { d.featureMode = "path"; d.featurePath = String(v); }
        break;
      case "pin":
      case "highlight":
      case "hidden":
      case "draft":
        d[en.key] = v === true;
        break;
      case "order":
        d.order = String(v);
        break;
      case "chapters_per_page":
        d.chapters = String(v);
        break;
      case "view": {
        const vw = String(v).trim().toLowerCase();
        if (vw === "blog" || vw === "book" || vw === "compare") d.view = vw;
        else extra = extra.concat(en.raw);
        break;
      }
      default:
        extra = extra.concat(en.raw);
    }
  });
  d.extra = extra.join("\n");
  d.blogPublish = false;
  return d;
}

export function fromRemote(text, path, sha) {
  text = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const name = path.split("/").pop();
  const d = parseFile(text, name);
  d.category = path.slice("blogs/posts/".length, -name.length - 1);
  const m = text.match(/^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
  const head = m ? m[0] : "";
  d.src = {
    path: path,
    sha: sha,
    head: head,
    sep: text.slice(head.length).match(/^\n*/)[0],
    tail: d.body.match(/\s*$/)[0],
    cat: catOf(d),
    slug: slugOf(d),
    fm: fmLines(d).join("\n"),
    at: Date.now(),
    day: today(),
  };
  d.updated = d.src.at;
  d.blogPublish = false;
  return d;
}

export function effectiveView(d) {
  if (d && (d.view === "blog" || d.view === "book" || d.view === "compare")) return d.view;
  const c = catOf(d || { category: "toy" });
  if (/^books(\/|$)/.test(c)) return "book";
  if (/^curator(\/|$)/.test(c)) return "compare";
  return "blog";
}
