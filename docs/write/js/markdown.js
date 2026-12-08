import { CALLOUTS } from "./constants.js";
import { esc } from "./utils.js";

let _assetUrlResolver = function () { return ""; };

export function registerAssetUrlResolver(fn) {
  _assetUrlResolver = fn;
}

const MD_RE = {
  fence: /^( {0,3})(`{3,}|~{3,})[ \t]*([^`]*)$/,
  heading: /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/,
  hr: /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/,
  quote: /^ {0,3}> ?/,
  list: /^( *)([-*+]|\d{1,9}[.)])(?:[ \t]+(.*))?$/,
  fnDef: /^ {0,3}\[\^([^\]]+)\]:[ \t]*(.*)$/,
  tableSep: /^ *\|? *:?-+:? *(\| *:?-+:? *)*\|? *$/,
  math: /^ {0,3}\$\$/,
};

export function isRemoteUrl(u) {
  return /^(https?:|data:image\/|blob:)/i.test(u);
}

export function safeHref(u) {
  return /^\s*(javascript|vbscript|data):/i.test(u) ? "#" : u;
}

export function headingId(t) {
  return t.toLowerCase().replace(/[^\p{L}\p{N}_]+/gu, "-").replace(/^-+|-+$/g, "");
}

export function imgPh(alt, src) {
  return '<span class="img-ph" role="img" aria-label="' + alt + '"><span class="ic">IMG</span><span><span class="t">' +
    (alt || "图片") + "</span><code>" + src + "</code></span></span>";
}

function imgTag(alt, src, width, ctx) {
  const raw = src.replace(/&amp;/g, "&");
  const local = isRemoteUrl(raw) ? "" : _assetUrlResolver(raw);
  if (local) {
    return '<img src="' + local + '" alt="' + alt + '" data-src="' + esc(raw) + '" loading="lazy"' +
      (width ? ' style="width:' + width + 'px"' : "") + ">";
  }
  const siteImg = !isRemoteUrl(raw) && ctx && ctx.resolveImg ? ctx.resolveImg(raw) : "";
  if (siteImg) {
    return '<img src="' + safeHref(siteImg) + '" alt="' + alt + '" data-src="' + esc(raw) + '" loading="lazy"' +
      (width ? ' style="width:' + width + 'px"' : "") + ">";
  }
  if (!isRemoteUrl(raw)) return imgPh(alt, src);
  return '<img src="' + safeHref(src) + '" alt="' + alt + '" data-src="' + src + '" loading="lazy"' +
    (width ? ' style="width:' + width + 'px"' : "") + ">";
}

export function inline(src, ctx) {
  const slots = [];
  function put(h) {
    return "\u0000" + (slots.push(h) - 1) + "\u0000";
  }
  let s = src.replace(/\\\n/g, function () { return put("<br>") + "\n"; });
  s = s.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, function (m, t, c) {
    return put("<code>" + esc(c.replace(/^ ([\s\S]*) $/, "$1")) + "</code>");
  });
  s = s.replace(/\\([\\`*_{}\[\]()#+\-.!|~$<>])/g, function (m, c) { return put(esc(c)); });
  s = s.replace(/\$\$([^$]+?)\$\$|\$(?=\S)([^$\n]*?\S)\$(?!\d)/g, function (m, a, b) {
    const tex = a || b;
    return put('<span class="math" data-tex="' + esc(tex) + '"' + (a ? ' data-display="1"' : "") + ">" + esc(tex) + "</span>");
  });
  s = s.replace(/<(https?:\/\/[^\s>]+)>/g, function (m, u) {
    return put('<a href="' + esc(u) + '" target="_blank" rel="noopener">' + esc(u) + "</a>");
  });
  s = esc(s);
  s = s.replace(/!\[\[([^\]|]+?)(?:\|([^\]]*))?\]\]/g, function (m, name, opt) {
    const w = /^\d+/.test(opt || "") ? parseInt(opt, 10) : 0;
    const rawName = name.replace(/&amp;/g, "&");
    const local = _assetUrlResolver(rawName);
    if (local) {
      return put('<img src="' + local + '" alt="' + esc(rawName.replace(/^.*\//, "")) + '" data-src="' + esc(rawName) + '" loading="lazy"' +
        (w ? ' style="width:' + w + 'px"' : "") + ">");
    }
    const siteImg = !isRemoteUrl(rawName) && ctx && ctx.resolveImg ? ctx.resolveImg(rawName) : "";
    if (siteImg) {
      return put('<img src="' + safeHref(siteImg) + '" alt="' + esc(rawName.replace(/^.*\//, "")) + '" data-src="' + esc(rawName) + '" loading="lazy"' +
        (w ? ' style="width:' + w + 'px"' : "") + ">");
    }
    return put(isRemoteUrl(rawName) ? imgTag(name, name, w, ctx) : imgPh(name.replace(/^.*\//, ""), name + (w ? " · " + w + "px" : "")));
  });
  s = s.replace(/!\[([^\]]*)\]\(\s*(?:&lt;)?([^)\s]+?)(?:&gt;)?(?:\s+&quot;[^)]*?&quot;)?\s*\)/g, function (m, alt, u) {
    return put(imgTag(alt, u, 0, ctx));
  });
  s = s.replace(/\[\[([^\]|]+?)(?:\|([^\]]*))?\]\]/g, function (m, target, alias) {
    const rawTarget = target.replace(/&amp;/g, "&");
    const resolved = ctx && ctx.resolveWiki ? ctx.resolveWiki(rawTarget) : "";
    const href = resolved ? safeHref(resolved) : "#";
    const title = resolved ? target : "站内引用：" + target;
    return put('<a class="wikilink" href="' + href + '" title="' + title + '">') + (alias || target) + put("</a>");
  });
  s = s.replace(/\[\^([^\]]+)\]/g, function (m, id) {
    if (!ctx || !ctx.defs[id]) return m;
    let n = ctx.order.indexOf(id);
    if (n < 0) {
      ctx.order.push(id);
      n = ctx.order.length - 1;
    }
    return put('<sup class="fn"><a href="#fn-' + (n + 1) + '" data-jump>[' + (n + 1) + "]</a></sup>");
  });
  s = s.replace(/\[([^\]]+)\]\(\s*(?:&lt;)?([^)\s]*?)(?:&gt;)?(?:\s+&quot;[^)]*?&quot;)?\s*\)/g, function (m, text, u) {
    const ext = /^https?:/i.test(u);
    return put('<a href="' + safeHref(u) + '"' + (ext ? ' target="_blank" rel="noopener"' : "") + ">") + text + put("</a>");
  });
  s = s.replace(/(^|[\s(（：:])(https?:\/\/[^\s<）)\u0000]+)/g, function (m, pre, u) {
    return pre + put('<a href="' + u + '" target="_blank" rel="noopener">' + u + "</a>");
  });
  s = s.replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "<strong>$2</strong>");
  s = s.replace(/~~(?=\S)([\s\S]*?\S)~~/g, "<del>$1</del>");
  s = s.replace(/\*(?=\S)([^*]*?\S)\*/g, "<em>$1</em>");
  s = s.replace(/(^|[^\w])_(?=\S)([^_]*?\S)_(?!\w)/g, "$1<em>$2</em>");
  s = s.replace(/ {2,}\n/g, "<br>\n");
  for (let guard = 0; guard < 3 && s.indexOf("\u0000") >= 0; guard++) {
    s = s.replace(/\u0000(\d+)\u0000/g, function (m, i) { return slots[+i]; });
  }
  return s;
}

function startsBlock(l) {
  return MD_RE.fence.test(l) || MD_RE.heading.test(l) || MD_RE.quote.test(l) || MD_RE.hr.test(l) ||
    MD_RE.math.test(l) || (MD_RE.list.test(l) && MD_RE.list.exec(l)[3] !== undefined);
}

function indentOf(l) {
  const m = l.match(/^ */);
  return m[0].length;
}

function codeBlock(code, info) {
  let lang = (info || "").split(/\s+/).filter(function (t) { return t && !/^hl:/i.test(t); })[0] || "";
  const tm = (info || "").match(/(?:title|file)=(\S+)/i);
  if (tm) lang = tm[1];
  return '<div class="code-block' + (lang ? " has-lang" : "") + '">' +
    (lang ? '<span class="code-lang">' + esc(lang) + "</span>" : "") +
    "<pre><code>" + esc(code) + "</code></pre></div>";
}

function splitRow(r) {
  r = r.trim();
  if (r[0] === "|") r = r.slice(1);
  if (r.slice(-1) === "|" && r.slice(-2) !== "\\|") r = r.slice(0, -1);
  return r.split(/(?<!\\)\|/).map(function (c) { return c.trim().replace(/\\\|/g, "|"); });
}

function quoteBlock(lines, ctx) {
  const segs = [];
  let seg = { kind: null, title: "", lines: [] };
  lines.forEach(function (l) {
    const m = l.match(/^\s*\[!(\w+)\][+-]?[ \t]*(.*)$/);
    if (m) {
      if (seg.kind || seg.lines.some(function (x) { return x.trim(); })) segs.push(seg);
      seg = { kind: m[1].toLowerCase(), title: m[2], lines: [] };
    } else seg.lines.push(l);
  });
  segs.push(seg);
  const pieces = [];
  let run = [];
  function flushRun() {
    if (!run.length) return;
    if (run.length >= 2) pieces.push('<div class="compare-grid">' + run.join("\n") + "</div>");
    else pieces.push(run[0]);
    run = [];
  }
  segs.forEach(function (sg) {
    if (!sg.kind) {
      flushRun();
      if (sg.lines.some(function (x) { return x.trim(); })) {
        pieces.push("<blockquote>" + blocks(sg.lines, ctx, false) + "</blockquote>");
      }
      return;
    }
    const title = sg.title.trim() ? inline(sg.title.trim(), ctx) : esc(CALLOUTS[sg.kind] || sg.kind);
    const html = '<div class="callout callout-' + sg.kind + '"><div class="callout-title">' + title +
      '</div><div class="callout-body">' + blocks(sg.lines, ctx, false) + "</div></div>";
    if (sg.kind === "position") run.push(html);
    else { flushRun(); pieces.push(html); }
  });
  flushRun();
  return pieces.join("\n");
}

function listBlock(lines, i, ctx) {
  const n = lines.length;
  const first = lines[i].match(MD_RE.list);
  const base = first[1].length;
  const ordered = /\d/.test(first[2]);
  const start = ordered ? parseInt(first[2], 10) : 1;
  const items = [];
  let it = null;
  let loose = false;
  let blank = false;
  while (i < n) {
    const l = lines[i];
    if (!l.trim()) { blank = true; i++; continue; }
    const m = l.match(MD_RE.list);
    const ind = indentOf(l);
    const sibling = m && ind >= base && ind < base + 4 && /\d/.test(m[2]) === ordered && !MD_RE.hr.test(l);
    if (sibling) {
      if (blank && it) loose = true;
      it = { lines: [m[3] || ""] };
      items.push(it);
      blank = false;
      i++;
      continue;
    }
    if (it && ind >= base + 4) {
      if (blank) { it.lines.push(""); if (!m) loose = true; }
      it.lines.push(l.slice(base + 4));
      blank = false;
      i++;
      continue;
    }
    if (it && !blank && !m && !startsBlock(l)) {
      it.lines.push(l.trim());
      i++;
      continue;
    }
    break;
  }
  const html = items.map(function (x) {
    let cls = "";
    let lead = "";
    const tm = x.lines[0].match(/^\[([ xX])\][ \t]+([\s\S]*)$/);
    if (tm) {
      cls = ' class="task"';
      lead = '<input type="checkbox" disabled' + (tm[1] === " " ? "" : " checked") + ">";
      x.lines[0] = tm[2];
    }
    return "<li" + cls + ">" + lead + blocks(x.lines, ctx, !loose) + "</li>";
  }).join("\n");
  const tag = ordered ? "ol" : "ul";
  return { html: "<" + tag + (ordered && start !== 1 ? ' start="' + start + '"' : "") + ">\n" + html + "\n</" + tag + ">", next: i };
}

function blocks(lines, ctx, tight) {
  const out = [];
  const n = lines.length;
  let i = 0;
  let m;
  while (i < n) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if ((m = line.match(MD_RE.fence))) {
      const fch = m[2][0];
      const flen = m[2].length;
      const ind = m[1].length;
      const buf = [];
      const close = new RegExp("^ {0,3}" + (fch === "`" ? "`" : "~") + "{" + flen + ",}[ \\t]*$");
      i++;
      while (i < n && !close.test(lines[i])) {
        buf.push(lines[i].slice(Math.min(ind, indentOf(lines[i]))));
        i++;
      }
      i++;
      out.push(codeBlock(buf.join("\n"), m[3].trim()));
      continue;
    }
    if (MD_RE.math.test(line)) {
      const rest = line.replace(MD_RE.math, "");
      const tex = [];
      const endAt = rest.indexOf("$$");
      if (endAt >= 0) { tex.push(rest.slice(0, endAt)); i++; }
      else {
        if (rest.trim()) tex.push(rest);
        i++;
        while (i < n && lines[i].indexOf("$$") < 0) { tex.push(lines[i]); i++; }
        if (i < n) { tex.push(lines[i].slice(0, lines[i].indexOf("$$"))); i++; }
      }
      const bodyTex = tex.join("\n").trim();
      out.push('<div class="math-block" data-tex="' + esc(bodyTex) + '" data-display="1">' + esc(bodyTex) + "</div>");
      continue;
    }
    if ((m = line.match(MD_RE.heading))) {
      const ht = (m[2] || "").trim();
      const lv = m[1].length;
      out.push("<h" + lv + ' id="' + esc(headingId(ht)) + '">' + inline(ht, ctx) + "</h" + lv + ">");
      i++;
      continue;
    }
    if (MD_RE.hr.test(line)) { out.push("<hr>"); i++; continue; }
    if (MD_RE.quote.test(line)) {
      const q = [];
      while (i < n && MD_RE.quote.test(lines[i])) {
        q.push(lines[i].replace(MD_RE.quote, ""));
        i++;
      }
      out.push(quoteBlock(q, ctx));
      continue;
    }
    if ((m = line.match(MD_RE.list)) && (m[3] !== undefined || (i + 1 < n && indentOf(lines[i + 1]) > indentOf(line)))) {
      const r = listBlock(lines, i, ctx);
      out.push(r.html);
      i = r.next;
      continue;
    }
    if (MD_RE.fnDef.test(line)) {
      i++;
      while (i < n && /^ {4}\S/.test(lines[i])) i++;
      continue;
    }
    if (line.indexOf("|") >= 0 && i + 1 < n && MD_RE.tableSep.test(lines[i + 1]) && lines[i + 1].indexOf("-") >= 0) {
      const head = splitRow(line);
      const aligns = splitRow(lines[i + 1]).map(function (c) {
        return /^:-+:$/.test(c) ? "center" : /-:$/.test(c) ? "right" : "";
      });
      i += 2;
      const rows = [];
      while (i < n && lines[i].trim() && lines[i].indexOf("|") >= 0) { rows.push(splitRow(lines[i])); i++; }
      const cell = function (tagName, c, k) {
        return "<" + tagName + (aligns[k] ? ' style="text-align:' + aligns[k] + '"' : "") + ">" + inline(c, ctx) + "</" + tagName + ">";
      };
      out.push('<div class="tbl"><table><thead><tr>' + head.map(function (c, k) { return cell("th", c, k); }).join("") +
        "</tr></thead><tbody>" + rows.map(function (rw) {
          return "<tr>" + head.map(function (_, k) { return cell("td", rw[k] || "", k); }).join("") + "</tr>";
        }).join("") + "</tbody></table></div>");
      continue;
    }
    const para = [line.replace(/^ +/, "")];
    let setext = 0;
    i++;
    while (i < n) {
      const l2 = lines[i];
      if (!l2.trim()) break;
      if (/^ {0,3}=+[ \t]*$/.test(l2)) { setext = 1; i++; break; }
      if (/^ {0,3}-+[ \t]*$/.test(l2)) { setext = 2; i++; break; }
      if (startsBlock(l2)) break;
      para.push(l2.replace(/^ +/, ""));
      i++;
    }
    const text = para.join("\n");
    if (setext) out.push("<h" + setext + ' id="' + esc(headingId(text)) + '">' + inline(text, ctx) + "</h" + setext + ">");
    else out.push(tight ? inline(text, ctx) : "<p>" + inline(text, ctx) + "</p>");
  }
  const grouped = [];
  let pos = [];
  function flushPos() {
    if (!pos.length) return;
    grouped.push(pos.length >= 2 ? '<div class="compare-grid">' + pos.join("\n") + "</div>" : pos[0]);
    pos = [];
  }
  out.forEach(function (blk) {
    if (blk.indexOf('<div class="callout callout-position">') === 0 && blk.indexOf('<div class="callout callout-', 35) < 0) pos.push(blk);
    else { flushPos(); grouped.push(blk); }
  });
  flushPos();
  return grouped.join("\n");
}

export function renderMarkdown(md, opts) {
  opts = opts || {};
  const lines = md.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n");
  const ctx = {
    defs: {},
    order: [],
    resolveImg: opts.resolveImg || null,
    resolveWiki: opts.resolveWiki || null,
  };
  let inFence = false;
  lines.forEach(function (l, k) {
    if (/^ {0,3}(```|~~~)/.test(l)) inFence = !inFence;
    const m = !inFence && l.match(MD_RE.fnDef);
    if (m) {
      const t = [m[2]];
      for (let j = k + 1; j < lines.length && /^ {4}\S/.test(lines[j]); j++) t.push(lines[j].trim());
      ctx.defs[m[1]] = t.join(" ");
    }
  });
  let html = blocks(lines, ctx, false);
  if (ctx.order.length) {
    html += '<div class="footnotes"><hr><ol>' + ctx.order.map(function (id, k) {
      return '<li id="fn-' + (k + 1) + '">' + inline(ctx.defs[id], ctx) + "</li>";
    }).join("") + "</ol></div>";
  }
  return html;
}

export function proseCount(md) {
  let inFence = false;
  const out = [];
  md.split("\n").forEach(function (l) {
    const s = l.trim();
    if (s.indexOf("```") === 0 || s.indexOf("~~~") === 0) { inFence = !inFence; return; }
    if (!inFence) out.push(l);
  });
  return out.join("\n").replace(/\s+/g, "").length;
}

export function firstHeading(md) {
  const m = md.match(/^ {0,3}#{1,6}[ \t]+(.+?)[ \t#]*$/m);
  return m ? m[1].trim() : "";
}

export function autoPreview(md) {
  const parts = [];
  let total = 0;
  let inCode = false;
  const lines = md.split("\n");
  for (let k = 0; k < lines.length; k++) {
    let s = lines[k].trim();
    if (/^(```|~~~)/.test(s)) { inCode = !inCode; continue; }
    if (inCode || !s || /^(#|>|!|\[\[|\[\^)/.test(s) || /^(---|\*\*\*|===)$/.test(s)) continue;
    if (s[0] === "|" && s.slice(-1) === "|") continue;
    s = s.replace(/^(?:[-*+]|\d+[.)])\s+/, "").replace(/^\[[ xX]\]\s*/, "");
    if (s.length < 8) continue;
    parts.push(s);
    total += s.length;
    if (total >= 260) break;
  }
  const t = parts.join(" ");
  return t.length > 260 ? t.slice(0, 260).replace(/\s+\S*$/, "") + "…" : t;
}
