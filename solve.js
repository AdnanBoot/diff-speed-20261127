const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

const UNDEF = -2;

function tokenizeAndIntern(text, map, idToLine) {
  const len = text.length;
  if (len === 0) return new Int32Array(0);
  const ids = [];
  let pos = 0;
  while (pos < len) {
    const nl = text.indexOf('\n', pos);
    const line = nl === -1 ? text.slice(pos) : text.slice(pos, nl + 1);
    pos = nl === -1 ? len : nl + 1;
    let id = map.get(line);
    if (id === undefined) {
      id = idToLine.length;
      map.set(line, id);
      idToLine.push(line);
    }
    ids.push(id);
  }
  const out = new Int32Array(ids.length);
  for (let i = 0; i < ids.length; i++) out[i] = ids[i];
  return out;
}

function computeEditRuns(a, b, oldLen, newLen) {
  const maxEdit = oldLen + newLen;
  const vLen = 2 * maxEdit + 3;
  const offset = maxEdit + 1;

  // V holds post-snake oldPos for each diagonal k at offset + k; UNDEF (-2) means undefined.
  const v = new Int32Array(vLen);
  v.fill(UNDEF);

  // Snapshots for backtracking: row d has d + 1 entries for k = -d, -d+2, ..., d.
  // Use an array of Int32Array rows to avoid huge upfront allocations when D is small.
  const trace = [];

  let oldPos = -1;
  let newPos = -1;
  while (oldPos + 1 < oldLen && newPos + 1 < newLen && a[oldPos + 1] === b[newPos + 1]) {
    oldPos++;
    newPos++;
  }

  let finalD = 0;
  let finalK = 0;
  let finalOldPos = oldPos;

  if (oldPos + 1 < oldLen || newPos + 1 < newLen) {
    v[offset] = oldPos;
    const row0 = new Int32Array(1);
    row0[0] = oldPos;
    trace.push(row0);

    let found = false;
    for (let d = 1; d <= maxEdit; d++) {
      const row = new Int32Array(d + 1);
      let rowIdx = 0;
      for (let k = -d; k <= d; k += 2) {
        const idx = offset + k;
        const removeOldPos = v[idx - 1];
        const addOldPos = v[idx + 1];
        // Diagonal k - 1 is not read again at this d.
        if (removeOldPos !== UNDEF) v[idx - 1] = UNDEF;

        const canRemove = removeOldPos !== UNDEF && removeOldPos + 1 < oldLen;
        const canAdd = addOldPos !== UNDEF && addOldPos - k < newLen;

        if (!canRemove && !canAdd) {
          v[idx] = UNDEF;
          row[rowIdx++] = UNDEF;
          continue;
        }

        const byDeletion = canRemove ? removeOldPos + 1 : UNDEF;
        const byInsertion = canAdd ? addOldPos : UNDEF;

        oldPos = byDeletion >= byInsertion ? byDeletion : byInsertion;
        newPos = oldPos - k;

        while (oldPos + 1 < oldLen && newPos + 1 < newLen && a[oldPos + 1] === b[newPos + 1]) {
          oldPos++;
          newPos++;
        }

        if (oldPos + 1 >= oldLen && newPos + 1 >= newLen) {
          finalD = d;
          finalK = k;
          finalOldPos = oldPos;
          found = true;
          break;
        }

        v[idx] = oldPos;
        row[rowIdx++] = oldPos;
      }
      if (found) break;
      trace.push(row);
    }
    if (!found) {
      throw new Error('makefun-diff: the search ended without reaching both ends');
    }
  }

  // Backtrack from (finalD, finalK, finalOldPos) to (0, 0, -1).
  const revKinds = [];
  const revCounts = [];
  let d = finalD;
  let k = finalK;
  let x = finalOldPos;

  while (d > 0) {
    const prevRow = trace[d - 1];
    // In row d - 1, diagonal kp has index (kp + (d - 1)) >> 1.
    const canRemove = k > -d;
    const canAdd = k < d;
    let removeOldPos = UNDEF;
    let addOldPos = UNDEF;
    if (canRemove) {
      removeOldPos = prevRow[(k - 1 + d - 1) >> 1];
    }
    if (canAdd) {
      addOldPos = prevRow[(k + 1 + d - 1) >> 1];
    }

    const validRemove = removeOldPos !== UNDEF && removeOldPos + 1 < oldLen;
    const validAdd = addOldPos !== UNDEF && addOldPos - k < newLen;

    const byDeletion = validRemove ? removeOldPos + 1 : UNDEF;
    const byInsertion = validAdd ? addOldPos : UNDEF;

    const isDelete = byDeletion >= byInsertion;
    const xPre = isDelete ? byDeletion : byInsertion;
    const snakeLen = x - xPre;
    if (snakeLen > 0) {
      revKinds.push(KEEP);
      revCounts.push(snakeLen);
    }
    if (isDelete) {
      revKinds.push(DELETE);
      revCounts.push(1);
      x = removeOldPos;
      k = k - 1;
    } else {
      revKinds.push(INSERT);
      revCounts.push(1);
      x = addOldPos;
      k = k + 1;
    }
    d--;
  }

  const initSnake = x + 1;
  if (initSnake > 0) {
    revKinds.push(KEEP);
    revCounts.push(initSnake);
  }

  return { revKinds, revCounts };
}

function written(op, line) {
  return line.endsWith('\n') ? `${op}${line}` : `${op}${line}\n%\n`;
}

export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }

  const map = new Map();
  const idToLine = [];
  const aIds = tokenizeAndIntern(input.old, map, idToLine);
  const bIds = tokenizeAndIntern(input.new, map, idToLine);
  const n = aIds.length;
  const m = bIds.length;

  let prefix = 0;
  while (prefix < n && prefix < m && aIds[prefix] === bIds[prefix]) prefix++;

  let suffix = 0;
  const maxSuffix = Math.min(n - prefix, m - prefix);
  while (suffix < maxSuffix && aIds[n - 1 - suffix] === bIds[m - 1 - suffix]) suffix++;

  const midOldLen = n - prefix - suffix;
  const midNewLen = m - prefix - suffix;

  if (midOldLen === 0 && midNewLen === 0) {
    return `${FORMAT} old=${n} new=${m} hunks=0 deleted=0 inserted=0\n`;
  }

  const { revKinds, revCounts } = computeEditRuns(
    aIds.subarray(prefix, n - suffix),
    bIds.subarray(prefix, m - suffix),
    midOldLen,
    midNewLen,
  );

  // Build change runs in forward order.
  const changes = [];
  let o = prefix;
  let p = prefix;
  let deleted = 0;
  let inserted = 0;

  for (let i = revKinds.length - 1; i >= 0; i--) {
    const kind = revKinds[i];
    const count = revCounts[i];
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes.length > 0 ? changes[changes.length - 1] : undefined;
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DELETE) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  const hunks = [];
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    const h = hunks.length > 0 ? hunks[hunks.length - 1] : undefined;
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) {
      h.push(c);
    } else {
      hunks.push([c]);
    }
  }

  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (let hi = 0; hi < hunks.length; hi++) {
    const h = hunks[hi];
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (let ci = 0; ci < h.length; ci++) {
      const c = h[ci];
      for (; at < c.o; at++) out.push(written('=', idToLine[aIds[at]]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', idToLine[aIds[c.o + i]]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', idToLine[bIds[c.p + i]]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', idToLine[aIds[at]]));
  }
  return out.join('');
}
