import { esc } from "./utils.js";

function splitDiffLines(text) {
  const s = String(text == null ? "" : text).replace(/\r\n?/g, "\n");
  if (!s) return [];
  const lines = s.split("\n");
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function lcsOps(a, b) {
  const m = a.length;
  const n = b.length;
  if (m === 0 && n === 0) return [];
  if (m === 0) return b.map(function (line, i) { return { type: "add", oldIdx: -1, newIdx: i, text: line }; });
  if (n === 0) return a.map(function (line, i) { return { type: "del", oldIdx: i, newIdx: -1, text: line }; });

  if (m * n > 200000) {
    const out = [];
    for (let i = 0; i < m; i++) out.push({ type: "del", oldIdx: i, newIdx: -1, text: a[i] });
    for (let j = 0; j < n; j++) out.push({ type: "add", oldIdx: -1, newIdx: j, text: b[j] });
    return out;
  }

  const dp = new Int32Array((m + 1) * (n + 1));
  const w = n + 1;
  for (let i = m - 1; i >= 0; i--) {
    const row = i * w;
    const nextRow = (i + 1) * w;
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) dp[row + j] = dp[nextRow + j + 1] + 1;
      else dp[row + j] = dp[nextRow + j] >= dp[row + j + 1] ? dp[nextRow + j] : dp[row + j + 1];
    }
  }

  const ops = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      ops.push({ type: "ctx", oldIdx: i, newIdx: j, text: a[i] });
      i++;
      j++;
    } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) {
      ops.push({ type: "del", oldIdx: i, newIdx: -1, text: a[i] });
      i++;
    } else {
      ops.push({ type: "add", oldIdx: -1, newIdx: j, text: b[j] });
      j++;
    }
  }
  while (i < m) { ops.push({ type: "del", oldIdx: i, newIdx: -1, text: a[i] }); i++; }
  while (j < n) { ops.push({ type: "add", oldIdx: -1, newIdx: j, text: b[j] }); j++; }
  return ops;
}

export function computeUnifiedDiff(oldText, newText, contextLines) {
  const ctx = contextLines == null ? 3 : contextLines;
  const oldLines = splitDiffLines(oldText);
  const newLines = splitDiffLines(newText);

  if (oldLines.length === 0 && newLines.length > 0) {
    return {
      status: "new",
      added: newLines.length,
      removed: 0,
      hunks: [{
        oldStart: 0, oldCount: 0, newStart: 1, newCount: newLines.length,
        lines: newLines.map(function (text, idx) {
          return { type: "add", oldLn: null, newLn: idx + 1, text: text };
        }),
      }],
    };
  }

  let pre = 0;
  while (pre < oldLines.length && pre < newLines.length && oldLines[pre] === newLines[pre]) pre++;
  if (pre === oldLines.length && pre === newLines.length) {
    return { status: "unchanged", added: 0, removed: 0, hunks: [] };
  }

  let suf = 0;
  while (
    suf < (oldLines.length - pre) &&
    suf < (newLines.length - pre) &&
    oldLines[oldLines.length - 1 - suf] === newLines[newLines.length - 1 - suf]
  ) {
    suf++;
  }

  const allOps = [];
  for (let i = 0; i < pre; i++) allOps.push({ type: "ctx", oldLn: i + 1, newLn: i + 1, text: oldLines[i] });

  const midOld = oldLines.slice(pre, oldLines.length - suf);
  const midNew = newLines.slice(pre, newLines.length - suf);
  const midOps = lcsOps(midOld, midNew);
  let added = 0;
  let removed = 0;
  midOps.forEach(function (op) {
    if (op.type === "add") added++;
    else if (op.type === "del") removed++;
    allOps.push({
      type: op.type,
      oldLn: op.oldIdx >= 0 ? pre + op.oldIdx + 1 : null,
      newLn: op.newIdx >= 0 ? pre + op.newIdx + 1 : null,
      text: op.text,
    });
  });

  for (let i = 0; i < suf; i++) {
    const oi = oldLines.length - suf + i;
    const ni = newLines.length - suf + i;
    allOps.push({ type: "ctx", oldLn: oi + 1, newLn: ni + 1, text: oldLines[oi] });
  }

  const ranges = [];
  allOps.forEach(function (op, idx) {
    if (op.type === "ctx") return;
    const from = Math.max(0, idx - ctx);
    const to = Math.min(allOps.length - 1, idx + ctx);
    if (ranges.length && from <= ranges[ranges.length - 1][1] + 1) {
      ranges[ranges.length - 1][1] = Math.max(ranges[ranges.length - 1][1], to);
    } else {
      ranges.push([from, to]);
    }
  });

  const hunks = ranges.map(function (rg) {
    const slice = allOps.slice(rg[0], rg[1] + 1);
    let oldCount = 0;
    let newCount = 0;
    let firstOld = null;
    let firstNew = null;
    slice.forEach(function (ln) {
      if (ln.type !== "add") {
        oldCount++;
        if (firstOld == null && ln.oldLn != null) firstOld = ln.oldLn;
      }
      if (ln.type !== "del") {
        newCount++;
        if (firstNew == null && ln.newLn != null) firstNew = ln.newLn;
      }
    });
    return {
      oldStart: firstOld || 0,
      oldCount: oldCount,
      newStart: firstNew || 0,
      newCount: newCount,
      lines: slice,
    };
  });

  return { status: "modified", added: added, removed: removed, hunks: hunks };
}

export function renderUnifiedDiffHtml(diff) {
  if (!diff || diff.status === "unchanged" || !diff.hunks || !diff.hunks.length) {
    return '<p class="hint" style="margin:4px 0">与远端基线完全一致，无内容改动。</p>';
  }
  const rows = [];
  diff.hunks.forEach(function (hk) {
    rows.push(
      '<tr class="diff-line diff-hunk"><td class="diff-ln"></td><td class="diff-ln"></td>' +
      '<td class="diff-code">@@ -' + hk.oldStart + "," + hk.oldCount + " +" + hk.newStart + "," + hk.newCount + " @@</td></tr>"
    );
    hk.lines.forEach(function (ln) {
      const cls = ln.type === "add" ? "diff-add" : ln.type === "del" ? "diff-del" : "";
      const prefix = ln.type === "add" ? "+" : ln.type === "del" ? "-" : " ";
      rows.push(
        '<tr class="diff-line ' + cls + '">' +
        '<td class="diff-ln">' + (ln.oldLn != null ? ln.oldLn : "") + "</td>" +
        '<td class="diff-ln">' + (ln.newLn != null ? ln.newLn : "") + "</td>" +
        '<td class="diff-code">' + prefix + esc(ln.text) + "</td></tr>"
      );
    });
  });
  return '<div class="diff-table-wrap"><table class="diff-table"><tbody>' + rows.join("") + "</tbody></table></div>";
}
