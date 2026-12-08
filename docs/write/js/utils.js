export function $(s, r) {
  return (r || document).querySelector(s);
}

export function $$(s, r) {
  return Array.prototype.slice.call((r || document).querySelectorAll(s));
}

export function esc(s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
  });
}

export function pad(n) {
  return (n < 10 ? "0" : "") + n;
}

export function today() {
  const d = new Date();
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}

export function nowHM() {
  const d = new Date();
  return pad(d.getHours()) + ":" + pad(d.getMinutes());
}

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

export function pixSvg(map) {
  const w = map[0].length;
  const h = map.length;
  let d = "";
  map.forEach(function (row, y) {
    row.replace(/#+/g, function (run, x) {
      d += "M" + x + " " + y + "h" + run.length + "v1h-" + run.length + "z";
    });
  });
  return '<svg viewBox="0 0 ' + w + " " + h + '" shape-rendering="crispEdges" aria-hidden="true"><path fill="currentColor" d="' + d + '"/></svg>';
}

export function relTime(t) {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 45) return "刚刚";
  if (s < 3600) return Math.round(s / 60) + " 分钟前";
  if (s < 86400) return Math.round(s / 3600) + " 小时前";
  const d = new Date(t);
  return (d.getMonth() + 1) + "月" + d.getDate() + "日";
}

export function clock(t) {
  const d = new Date(t);
  return pad(d.getHours()) + ":" + pad(d.getMinutes());
}

export function b64utf8(s) {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export function unb64utf8(s) {
  const bin = atob(String(s).replace(/\s+/g, ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function blobB64(blob) {
  return blob.arrayBuffer().then(function (buf) {
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  });
}

export function sha1Js(bytes) {
  function rol(n, b) {
    return ((n << b) | (n >>> (32 - b))) >>> 0;
  }
  const ml = bytes.length;
  const withOne = ml + 1;
  const paddedLen = Math.ceil((withOne + 8) / 64) * 64;
  const m = new Uint8Array(paddedLen);
  m.set(bytes, 0);
  m[ml] = 0x80;
  const bitHi = Math.floor((ml * 8) / 4294967296);
  const bitLo = (ml * 8) >>> 0;
  m[paddedLen - 8] = (bitHi >>> 24) & 255;
  m[paddedLen - 7] = (bitHi >>> 16) & 255;
  m[paddedLen - 6] = (bitHi >>> 8) & 255;
  m[paddedLen - 5] = bitHi & 255;
  m[paddedLen - 4] = (bitLo >>> 24) & 255;
  m[paddedLen - 3] = (bitLo >>> 16) & 255;
  m[paddedLen - 2] = (bitLo >>> 8) & 255;
  m[paddedLen - 1] = bitLo & 255;
  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  const w = new Uint32Array(80);
  for (let i = 0; i < paddedLen; i += 64) {
    for (let t = 0; t < 16; t++) {
      w[t] = ((m[i + t * 4] << 24) | (m[i + t * 4 + 1] << 16) | (m[i + t * 4 + 2] << 8) | m[i + t * 4 + 3]) >>> 0;
    }
    for (let t = 16; t < 80; t++) w[t] = rol(w[t - 3] ^ w[t - 8] ^ w[t - 14] ^ w[t - 16], 1);
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let t = 0; t < 80; t++) {
      let f, k;
      if (t < 20) { f = (b & c) | ((~b) & d); k = 0x5a827999; }
      else if (t < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
      else if (t < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc; }
      else { f = b ^ c ^ d; k = 0xca62c1d6; }
      const temp = (rol(a, 5) + f + e + k + w[t]) >>> 0;
      e = d; d = c; c = rol(b, 30); b = a; a = temp;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }
  return [h0, h1, h2, h3, h4].map(function (x) {
    return ("00000000" + x.toString(16)).slice(-8);
  }).join("");
}

export async function gitBlobSha1(textOrBytes) {
  const bodyBytes = typeof textOrBytes === "string" ? new TextEncoder().encode(textOrBytes) : new Uint8Array(textOrBytes);
  const headBytes = new TextEncoder().encode("blob " + bodyBytes.length + "\0");
  const full = new Uint8Array(headBytes.length + bodyBytes.length);
  full.set(headBytes, 0);
  full.set(bodyBytes, headBytes.length);
  if (window.crypto && crypto.subtle && crypto.subtle.digest) {
    try {
      const buf = await crypto.subtle.digest("SHA-1", full);
      return Array.prototype.map.call(new Uint8Array(buf), function (x) {
        return ("00" + x.toString(16)).slice(-2);
      }).join("");
    } catch (e) { /* fallback */ }
  }
  return sha1Js(full);
}

export function fallbackCopy(text) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.cssText = "position:fixed;top:-100px;opacity:0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
  ta.remove();
  return ok;
}

export function copyText(text, okMsg) {
  const done = function () { toast(okMsg); };
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).then(done, function () {
      fallbackCopy(text) ? done() : toast("复制失败");
    });
  } else if (fallbackCopy(text)) done();
  else toast("复制失败");
}

let _toastTimer = 0;
export function toast(msg) {
  const t = $("#toast");
  if (!t) return;
  t.textContent = msg;
  t.classList.add("is-on");
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(function () { t.classList.remove("is-on"); }, 2200);
}
