const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

const UNDEF = -2;
const SLAB_SHIFT = 18; // 262,144 ints = 1 MB per slab
const SLAB_SIZE = 1 << SLAB_SHIFT;
const SLAB_MASK = SLAB_SIZE - 1;
const FULL_TRACE_LIMIT = 8192;
const CKPT_STEP = 64;

function tokenizeAndIntern(text, map, idToLine) {
  const len = text.length;
  if (len === 0) return new Int32Array(0);
  let cap = (len >> 4) + 64;
  let ids = new Int32Array(cap);
  let count = 0;
  let pos = 0;
  while (pos < len) {
    const nl = text.indexOf('\n', pos);
    let line;
    if (nl === -1) {
      line = text.slice(pos);
      pos = len;
    } else {
      line = text.slice(pos, nl + 1);
      pos = nl + 1;
    }
    let id = map.get(line);
    if (id === undefined) {
      id = idToLine.length;
      map.set(line, id);
      idToLine.push(line);
    }
    if (count === cap) {
      cap <<= 1;
      const next = new Int32Array(cap);
      next.set(ids);
      ids = next;
    }
    ids[count++] = id;
  }
  return ids.subarray(0, count);
}

function stepRow(a, oldLen, b, newLen, prevRow, curRow, d) {
  // i = 0: k = -d (insertion from prevRow[0] only)
  const add0 = prevRow[0];
  if (add0 !== UNDEF && add0 + d < newLen) {
    let oldPos = add0;
    let newPos = oldPos + d;
    while (a[oldPos + 1] === b[newPos + 1]) {
      oldPos++;
      newPos++;
    }
    curRow[0] = oldPos;
  } else {
    curRow[0] = UNDEF;
  }

  let prevLeft = add0;
  let k = 2 - d;
  for (let i = 1; i < d; i++, k += 2) {
    const removeOldPos = prevLeft;
    const addOldPos = prevRow[i];
    prevLeft = addOldPos;

    const canRemove = removeOldPos !== UNDEF && removeOldPos + 1 < oldLen;
    const canAdd = addOldPos !== UNDEF && addOldPos - k < newLen;

    if (!canRemove && !canAdd) {
      curRow[i] = UNDEF;
      continue;
    }

    const byDeletion = canRemove ? removeOldPos + 1 : UNDEF;
    const byInsertion = canAdd ? addOldPos : UNDEF;

    let oldPos = byDeletion >= byInsertion ? byDeletion : byInsertion;
    let newPos = oldPos - k;

    while (a[oldPos + 1] === b[newPos + 1]) {
      oldPos++;
      newPos++;
    }
    curRow[i] = oldPos;
  }

  // i = d: k = d (deletion from prevRow[d - 1] only)
  if (prevLeft !== UNDEF && prevLeft + 1 < oldLen) {
    let oldPos = prevLeft + 1;
    let newPos = oldPos - d;
    while (a[oldPos + 1] === b[newPos + 1]) {
      oldPos++;
      newPos++;
    }
    curRow[d] = oldPos;
  } else {
    curRow[d] = UNDEF;
  }
}

function computeEditRuns(aSrc, aOff, oldLen, bSrc, bOff, newLen) {
  // Copy middle slices with distinct sentinels at the end so the snake loop needs no bounds checks.
  const a = new Int32Array(oldLen + 1);
  a.set(aSrc.subarray(aOff, aOff + oldLen));
  a[oldLen] = -1;

  const b = new Int32Array(newLen + 1);
  b.set(bSrc.subarray(bOff, bOff + newLen));
  b[newLen] = -2;

  const maxEdit = oldLen + newLen;
  let rowCap = 1024;
  if (rowCap > maxEdit + 2) rowCap = maxEdit + 2;
  let prevRow = new Int32Array(rowCap);
  let curRow = new Int32Array(rowCap);

  // Store dense trace rows for d < FULL_TRACE_LIMIT in 1 MB slabs.
  const slabs = [new Int32Array(SLAB_SIZE)];
  let slabIdx = 0;
  let slabPos = 0;
  let rowOffArr = new Uint32Array(Math.min(maxEdit + 1, FULL_TRACE_LIMIT + 1));

  // Sparse checkpoints for d >= FULL_TRACE_LIMIT every CKPT_STEP steps.
  const ckpts = [];

  let oldPos = -1;
  let newPos = -1;
  while (a[oldPos + 1] === b[newPos + 1]) {
    oldPos++;
    newPos++;
  }

  let finalD = 0;
  let finalK = 0;
  let finalOldPos = oldPos;

  if (oldPos + 1 < oldLen || newPos + 1 < newLen) {
    prevRow[0] = oldPos;
    rowOffArr[0] = 0;
    slabs[0][0] = oldPos;
    slabPos = 1;

    let found = false;
    for (let d = 1; d <= maxEdit; d++) {
      const rowLen = d + 1;
      if (rowLen > rowCap) {
        rowCap <<= 1;
        const nextPrev = new Int32Array(rowCap);
        nextPrev.set(prevRow.subarray(0, d));
        prevRow = nextPrev;
        curRow = new Int32Array(rowCap);
      }

      // i = 0: k = -d
      let prevLeft = prevRow[0];
      if (prevLeft !== UNDEF && prevLeft + d < newLen) {
        oldPos = prevLeft;
        newPos = oldPos + d;
        while (a[oldPos + 1] === b[newPos + 1]) {
          oldPos++;
          newPos++;
        }
        if (oldPos + 1 >= oldLen && newPos + 1 >= newLen) {
          finalD = d;
          finalK = -d;
          finalOldPos = oldPos;
          found = true;
        } else {
          curRow[0] = oldPos;
        }
      } else {
        curRow[0] = UNDEF;
      }

      if (!found) {
        let k = 2 - d;
        for (let i = 1; i < d; i++, k += 2) {
          const removeOldPos = prevLeft;
          const addOldPos = prevRow[i];
          prevLeft = addOldPos;

          const canRemove = removeOldPos !== UNDEF && removeOldPos + 1 < oldLen;
          const canAdd = addOldPos !== UNDEF && addOldPos - k < newLen;

          if (!canRemove && !canAdd) {
            curRow[i] = UNDEF;
            continue;
          }

          const byDeletion = canRemove ? removeOldPos + 1 : UNDEF;
          const byInsertion = canAdd ? addOldPos : UNDEF;

          oldPos = byDeletion >= byInsertion ? byDeletion : byInsertion;
          newPos = oldPos - k;

          while (a[oldPos + 1] === b[newPos + 1]) {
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
          curRow[i] = oldPos;
        }
      }

      // i = d: k = d
      if (!found) {
        if (prevLeft !== UNDEF && prevLeft + 1 < oldLen) {
          oldPos = prevLeft + 1;
          newPos = oldPos - d;
          while (a[oldPos + 1] === b[newPos + 1]) {
            oldPos++;
            newPos++;
          }
          if (oldPos + 1 >= oldLen && newPos + 1 >= newLen) {
            finalD = d;
            finalK = d;
            finalOldPos = oldPos;
            found = true;
          } else {
            curRow[d] = oldPos;
          }
        } else {
          curRow[d] = UNDEF;
        }
      }

      if (found) break;

      if (d < FULL_TRACE_LIMIT) {
        if (slabPos + rowLen > SLAB_SIZE) {
          slabs.push(new Int32Array(SLAB_SIZE));
          slabIdx++;
          slabPos = 0;
        }
        rowOffArr[d] = (slabIdx << SLAB_SHIFT) | slabPos;
        slabs[slabIdx].set(curRow.subarray(0, rowLen), slabPos);
        slabPos += rowLen;
      } else if (((d - FULL_TRACE_LIMIT) & (CKPT_STEP - 1)) === 0) {
        ckpts.push(curRow.slice(0, rowLen));
      }

      const tmp = prevRow;
      prevRow = curRow;
      curRow = tmp;
    }

    if (!found) {
      throw new Error('makefun-diff: the search ended without reaching both ends');
    }
  }

  // Backtrack from (finalD, finalK, finalOldPos) to (0, 0, -1).
  const revKinds = new Uint8Array(finalD * 2 + 1);
  const revCounts = new Int32Array(finalD * 2 + 1);
  let revLen = 0;

  let d = finalD;
  let k = finalK;
  let x = finalOldPos;

  // If d > FULL_TRACE_LIMIT, replay from checkpoints in blocks of CKPT_STEP.
  if (d > FULL_TRACE_LIMIT) {
    const blockRows = new Array(CKPT_STEP);
    while (d > FULL_TRACE_LIMIT) {
      const ckptIdx = Math.floor((d - 1 - FULL_TRACE_LIMIT) / CKPT_STEP);
      const baseD = FULL_TRACE_LIMIT + ckptIdx * CKPT_STEP;
      const ckptRow = ckpts[ckptIdx];
      let bPrev = ckptRow;
      const steps = d - 1 - baseD;
      for (let s = 1; s <= steps; s++) {
        const sd = baseD + s;
        const bCur = new Int32Array(sd + 1);
        stepRow(a, oldLen, b, newLen, bPrev, bCur, sd);
        blockRows[s] = bCur;
        bPrev = bCur;
      }
      blockRows[0] = ckptRow;

      while (d > baseD) {
        const prevRowLocal = blockRows[d - 1 - baseD];
        const removeOldPos = k > -d ? prevRowLocal[(k - 1 + d - 1) >> 1] : UNDEF;
        const addOldPos = k < d ? prevRowLocal[(k + 1 + d - 1) >> 1] : UNDEF;

        const validRemove = removeOldPos !== UNDEF && removeOldPos + 1 < oldLen;
        const validAdd = addOldPos !== UNDEF && addOldPos - k < newLen;

        const byDeletion = validRemove ? removeOldPos + 1 : UNDEF;
        const byInsertion = validAdd ? addOldPos : UNDEF;

        const isDelete = byDeletion >= byInsertion;
        const xPre = isDelete ? byDeletion : byInsertion;
        const snakeLen = x - xPre;
        if (snakeLen > 0) {
          revKinds[revLen] = KEEP;
          revCounts[revLen] = snakeLen;
          revLen++;
        }
        if (isDelete) {
          revKinds[revLen] = DELETE;
          revCounts[revLen] = 1;
          revLen++;
          x = removeOldPos;
          k = k - 1;
        } else {
          revKinds[revLen] = INSERT;
          revCounts[revLen] = 1;
          revLen++;
          x = addOldPos;
          k = k + 1;
        }
        d--;
      }
    }
  }

  while (d > 0) {
    const base = rowOffArr[d - 1];
    const sIdx = base >>> SLAB_SHIFT;
    const sOff = base & SLAB_MASK;
    const slab = slabs[sIdx];

    const removeOldPos = k > -d ? slab[sOff + ((k - 1 + d - 1) >> 1)] : UNDEF;
    const addOldPos = k < d ? slab[sOff + ((k + 1 + d - 1) >> 1)] : UNDEF;

    const validRemove = removeOldPos !== UNDEF && removeOldPos + 1 < oldLen;
    const validAdd = addOldPos !== UNDEF && addOldPos - k < newLen;

    const byDeletion = validRemove ? removeOldPos + 1 : UNDEF;
    const byInsertion = validAdd ? addOldPos : UNDEF;

    const isDelete = byDeletion >= byInsertion;
    const xPre = isDelete ? byDeletion : byInsertion;
    const snakeLen = x - xPre;
    if (snakeLen > 0) {
      revKinds[revLen] = KEEP;
      revCounts[revLen] = snakeLen;
      revLen++;
    }
    if (isDelete) {
      revKinds[revLen] = DELETE;
      revCounts[revLen] = 1;
      revLen++;
      x = removeOldPos;
      k = k - 1;
    } else {
      revKinds[revLen] = INSERT;
      revCounts[revLen] = 1;
      revLen++;
      x = addOldPos;
      k = k + 1;
    }
    d--;
  }

  const initSnake = x + 1;
  if (initSnake > 0) {
    revKinds[revLen] = KEEP;
    revCounts[revLen] = initSnake;
    revLen++;
  }

  return { revKinds, revCounts, revLen };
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
  const minNM = n < m ? n : m;
  while (prefix < minNM && aIds[prefix] === bIds[prefix]) prefix++;

  let suffix = 0;
  const maxSuffix = minNM - prefix;
  while (suffix < maxSuffix && aIds[n - 1 - suffix] === bIds[m - 1 - suffix]) suffix++;

  const midOldLen = n - prefix - suffix;
  const midNewLen = m - prefix - suffix;

  if (midOldLen === 0 && midNewLen === 0) {
    return `${FORMAT} old=${n} new=${m} hunks=0 deleted=0 inserted=0\n`;
  }

  const { revKinds, revCounts, revLen } = computeEditRuns(
    aIds,
    prefix,
    midOldLen,
    bIds,
    prefix,
    midNewLen,
  );

  // Build change runs in forward order.
  const changes = [];
  let o = prefix;
  let p = prefix;
  let deleted = 0;
  let inserted = 0;

  for (let i = revLen - 1; i >= 0; i--) {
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
    const oldStart = first.o > CONTEXT ? first.o - CONTEXT : 0;
    const newStart = first.p - (first.o - oldStart);
    const remAfter = n - (last.o + last.dels);
    const after = remAfter < CONTEXT ? remAfter : CONTEXT;
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (let ci = 0; ci < h.length; ci++) {
      const c = h[ci];
      for (; at < c.o; at++) {
        const line = idToLine[aIds[at]];
        out.push(line.endsWith('\n') ? '=' + line : '=' + line + '\n%\n');
      }
      for (let i = 0; i < c.dels; i++) {
        const line = idToLine[aIds[c.o + i]];
        out.push(line.endsWith('\n') ? '-' + line : '-' + line + '\n%\n');
      }
      for (let i = 0; i < c.ins; i++) {
        const line = idToLine[bIds[c.p + i]];
        out.push(line.endsWith('\n') ? '+' + line : '+' + line + '\n%\n');
      }
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) {
      const line = idToLine[aIds[at]];
      out.push(line.endsWith('\n') ? '=' + line : '=' + line + '\n%\n');
    }
  }
  return out.join('');
}
