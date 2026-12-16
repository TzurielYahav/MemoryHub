import { CanvasNode } from '../types/domain';

export type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

export interface RectBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AlignmentGuide {
  type: 'vertical' | 'horizontal';
  pos: number; // x for vertical, y for horizontal
  start: number; // minY for vertical, minX for horizontal
  end: number; // maxY for vertical, maxX for horizontal
}

export interface SpacingGuide {
  type: 'spacing-horizontal' | 'spacing-vertical';
  start: number; // x1 for horizontal, y1 for vertical
  end: number; // x2 for horizontal, y2 for vertical
  crossPos: number; // y for horizontal, x for vertical
  distance: number; // rounded pixel gap
}

export type CanvasGuide = AlignmentGuide | SpacingGuide;

/**
 * Ensures any newly created shape is placed strictly above all existing shapes.
 */
export function getNextFrontZIndex(nodes: ReadonlyArray<Pick<CanvasNode, 'zIndex'>>): number {
  let maxZ = 0;
  for (const n of nodes) {
    if (typeof n.zIndex === 'number' && Number.isFinite(n.zIndex) && n.zIndex > maxZ) {
      maxZ = n.zIndex;
    }
  }
  return maxZ + 1;
}

/**
 * Returns the world-space start and end points of a 'line' node.
 */
export function getLineWorldEndpoints(node: Pick<CanvasNode, 'x' | 'y' | 'width' | 'height' | 'lineStart' | 'lineEnd'>): {
  p1: { x: number; y: number };
  p2: { x: number; y: number };
} {
  const s = node.lineStart ?? { rx: 0, ry: 0.5 };
  const e = node.lineEnd ?? { rx: 1, ry: 0.5 };
  return {
    p1: { x: node.x + s.rx * node.width, y: node.y + s.ry * node.height },
    p2: { x: node.x + e.rx * node.width, y: node.y + e.ry * node.height },
  };
}

/**
 * Converts two world-space endpoints into a bounding box + normalized [0..1] endpoint coordinates,
 * guaranteeing a minimum clickable box thickness on both axes.
 */
export function buildLineBoundsFromEndpoints(
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  minBox: number = 24
): {
  x: number;
  y: number;
  width: number;
  height: number;
  lineStart: { rx: number; ry: number };
  lineEnd: { rx: number; ry: number };
} {
  const minX = Math.min(p1.x, p2.x);
  const maxX = Math.max(p1.x, p2.x);
  const minY = Math.min(p1.y, p2.y);
  const maxY = Math.max(p1.y, p2.y);

  let x = minX;
  let width = maxX - minX;
  if (width < minBox) {
    const midX = (minX + maxX) / 2;
    x = Math.round(midX - minBox / 2);
    width = minBox;
  } else {
    x = Math.round(x);
    width = Math.round(width);
  }

  let y = minY;
  let height = maxY - minY;
  if (height < minBox) {
    const midY = (minY + maxY) / 2;
    y = Math.round(midY - minBox / 2);
    height = minBox;
  } else {
    y = Math.round(y);
    height = Math.round(height);
  }

  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

  return {
    x,
    y,
    width,
    height,
    lineStart: {
      rx: clamp01((p1.x - x) / width),
      ry: clamp01((p1.y - y) / height),
    },
    lineEnd: {
      rx: clamp01((p2.x - x) / width),
      ry: clamp01((p2.y - y) / height),
    },
  };
}

/**
 * Snaps a dragged line endpoint to 45° angles (when Shift is held) or gently snaps
 * to horizontal / vertical when within `axisSnapThreshold` pixels.
 */
export function snapLineEndpoint(
  fixedPt: { x: number; y: number },
  movingPt: { x: number; y: number },
  snapAngles: boolean,
  axisSnapThreshold: number = 7
): { x: number; y: number } {
  const dx = movingPt.x - fixedPt.x;
  const dy = movingPt.y - fixedPt.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 1) return { x: Math.round(movingPt.x), y: Math.round(movingPt.y) };

  if (snapAngles) {
    const angle = Math.atan2(dy, dx);
    const step = Math.PI / 4; // 45-degree increments
    const snappedAngle = Math.round(angle / step) * step;
    return {
      x: Math.round(fixedPt.x + Math.cos(snappedAngle) * dist),
      y: Math.round(fixedPt.y + Math.sin(snappedAngle) * dist),
    };
  }

  let nextX = movingPt.x;
  let nextY = movingPt.y;
  if (Math.abs(dy) <= axisSnapThreshold) {
    nextY = fixedPt.y;
  } else if (Math.abs(dx) <= axisSnapThreshold) {
    nextX = fixedPt.x;
  }
  return { x: Math.round(nextX), y: Math.round(nextY) };
}

function strictlyContains(outer: RectBox, inner: RectBox): boolean {
  return (
    outer.x < inner.x &&
    outer.x + outer.width > inner.x + inner.width &&
    outer.y < inner.y &&
    outer.y + outer.height > inner.y + inner.height
  );
}

/**
 * Builds a clean non-overlapping left/right or top/bottom chain around a reference rect
 * for equal-spacing detection.
 */
function buildNonOverlappingLeftChain(peers: RectBox[], startEdge: number): RectBox[] {
  // peers already filtered to those strictly to the left (p.x + p.width <= startEdge + 1)
  // Sort by right edge descending so we walk outward from the moving shape
  const sorted = [...peers].sort((a, b) => b.x + b.width - (a.x + a.width));
  const chain: RectBox[] = [];
  let cursorLeft = startEdge;
  for (const p of sorted) {
    if (p.x + p.width <= cursorLeft + 1) {
      chain.push(p);
      cursorLeft = p.x;
    }
  }
  return chain.reverse();
}

function buildNonOverlappingRightChain(peers: RectBox[], startEdge: number): RectBox[] {
  const sorted = [...peers].sort((a, b) => a.x - b.x);
  const chain: RectBox[] = [];
  let cursorRight = startEdge;
  for (const p of sorted) {
    if (p.x >= cursorRight - 1) {
      chain.push(p);
      cursorRight = p.x + p.width;
    }
  }
  return chain;
}

function buildNonOverlappingTopChain(peers: RectBox[], startEdge: number): RectBox[] {
  const sorted = [...peers].sort((a, b) => b.y + b.height - (a.y + a.height));
  const chain: RectBox[] = [];
  let cursorTop = startEdge;
  for (const p of sorted) {
    if (p.y + p.height <= cursorTop + 1) {
      chain.push(p);
      cursorTop = p.y;
    }
  }
  return chain.reverse();
}

function buildNonOverlappingBottomChain(peers: RectBox[], startEdge: number): RectBox[] {
  const sorted = [...peers].sort((a, b) => a.y - b.y);
  const chain: RectBox[] = [];
  let cursorBottom = startEdge;
  for (const p of sorted) {
    if (p.y >= cursorBottom - 1) {
      chain.push(p);
      cursorBottom = p.y + p.height;
    }
  }
  return chain;
}

const MIN_SPACING_GAP = 4;

/**
 * Computes smart snapping (both edge/center alignment AND equal-distance spacing in a line)
 * and returns the snapped delta along with all active AlignmentGuide and SpacingGuide lines.
 */
export function computeDragSnapAndGuides(
  initialRect: RectBox,
  rawDx: number,
  rawDy: number,
  otherNodes: ReadonlyArray<RectBox>,
  options: { snapThreshold?: number; disableSnap?: boolean } = {}
): { finalDx: number; finalDy: number; guides: CanvasGuide[] } {
  const snapThreshold = options.snapThreshold ?? 6;
  if (options.disableSnap || otherNodes.length === 0) {
    return { finalDx: rawDx, finalDy: rawDy, guides: [] };
  }

  const proposedX = initialRect.x + rawDx;
  const proposedY = initialRect.y + rawDy;
  const w = initialRect.width;
  const h = initialRect.height;
  const proposedRect: RectBox = { x: proposedX, y: proposedY, width: w, height: h };

  // 1. Best X snap: edge/center alignment OR horizontal equal spacing
  let bestXDiff = snapThreshold + 1;
  let snapDeltaX = 0;

  const myXPoints = [proposedX, proposedX + w / 2, proposedX + w];
  for (const other of otherNodes) {
    const otherXPoints = [other.x, other.x + other.width / 2, other.x + other.width];
    for (const myX of myXPoints) {
      for (const otherX of otherXPoints) {
        const diff = Math.abs(myX - otherX);
        if (diff <= snapThreshold && diff < bestXDiff) {
          bestXDiff = diff;
          snapDeltaX = otherX - myX;
        }
      }
    }
  }

  // Horizontal equal-spacing candidates
  const rowPeersForSnap = otherNodes.filter(
    (o) =>
      !strictlyContains(o, proposedRect) &&
      Math.min(proposedY + h, o.y + o.height) > Math.max(proposedY, o.y)
  );
  const leftSnapChain = buildNonOverlappingLeftChain(
    rowPeersForSnap.filter((o) => o.x + o.width <= proposedX + snapThreshold),
    proposedX + snapThreshold
  );
  const rightSnapChain = buildNonOverlappingRightChain(
    rowPeersForSnap.filter((o) => o.x >= proposedX + w - snapThreshold),
    proposedX + w - snapThreshold
  );

  const trySnapX = (targetX: number) => {
    const diff = Math.abs(targetX - proposedX);
    if (diff <= snapThreshold && diff < bestXDiff) {
      bestXDiff = diff;
      snapDeltaX = targetX - proposedX;
    }
  };

  const L1 = leftSnapChain[leftSnapChain.length - 1];
  const L2 = leftSnapChain[leftSnapChain.length - 2];
  const R1 = rightSnapChain[0];
  const R2 = rightSnapChain[1];

  // Between L1 and R1
  if (L1 && R1) {
    const avail = R1.x - (L1.x + L1.width);
    const gap = (avail - w) / 2;
    if (gap >= MIN_SPACING_GAP) {
      trySnapX(L1.x + L1.width + gap);
    }
  }
  // Right of L2, L1
  if (L2 && L1) {
    const gap = L1.x - (L2.x + L2.width);
    if (gap >= MIN_SPACING_GAP) {
      trySnapX(L1.x + L1.width + gap);
    }
  }
  // Left of R1, R2
  if (R1 && R2) {
    const gap = R2.x - (R1.x + R1.width);
    if (gap >= MIN_SPACING_GAP) {
      trySnapX(R1.x - gap - w);
    }
  }

  const finalDx = bestXDiff <= snapThreshold ? rawDx + snapDeltaX : rawDx;

  // 2. Best Y snap: edge/center alignment OR vertical equal spacing
  let bestYDiff = snapThreshold + 1;
  let snapDeltaY = 0;

  const myYPoints = [proposedY, proposedY + h / 2, proposedY + h];
  for (const other of otherNodes) {
    const otherYPoints = [other.y, other.y + other.height / 2, other.y + other.height];
    for (const myY of myYPoints) {
      for (const otherY of otherYPoints) {
        const diff = Math.abs(myY - otherY);
        if (diff <= snapThreshold && diff < bestYDiff) {
          bestYDiff = diff;
          snapDeltaY = otherY - myY;
        }
      }
    }
  }

  // Vertical equal-spacing candidates
  const colPeersForSnap = otherNodes.filter(
    (o) =>
      !strictlyContains(o, proposedRect) &&
      Math.min(proposedX + w, o.x + o.width) > Math.max(proposedX, o.x)
  );
  const topSnapChain = buildNonOverlappingTopChain(
    colPeersForSnap.filter((o) => o.y + o.height <= proposedY + snapThreshold),
    proposedY + snapThreshold
  );
  const bottomSnapChain = buildNonOverlappingBottomChain(
    colPeersForSnap.filter((o) => o.y >= proposedY + h - snapThreshold),
    proposedY + h - snapThreshold
  );

  const trySnapY = (targetY: number) => {
    const diff = Math.abs(targetY - proposedY);
    if (diff <= snapThreshold && diff < bestYDiff) {
      bestYDiff = diff;
      snapDeltaY = targetY - proposedY;
    }
  };

  const T1 = topSnapChain[topSnapChain.length - 1];
  const T2 = topSnapChain[topSnapChain.length - 2];
  const B1 = bottomSnapChain[0];
  const B2 = bottomSnapChain[1];

  // Between T1 and B1
  if (T1 && B1) {
    const avail = B1.y - (T1.y + T1.height);
    const gap = (avail - h) / 2;
    if (gap >= MIN_SPACING_GAP) {
      trySnapY(T1.y + T1.height + gap);
    }
  }
  // Below T2, T1
  if (T2 && T1) {
    const gap = T1.y - (T2.y + T2.height);
    if (gap >= MIN_SPACING_GAP) {
      trySnapY(T1.y + T1.height + gap);
    }
  }
  // Above B1, B2
  if (B1 && B2) {
    const gap = B2.y - (B1.y + B1.height);
    if (gap >= MIN_SPACING_GAP) {
      trySnapY(B1.y - gap - h);
    }
  }

  const finalDy = bestYDiff <= snapThreshold ? rawDy + snapDeltaY : rawDy;

  // 3. Collect all active guides at the final snapped position
  const snappedX = Math.round(initialRect.x + finalDx);
  const snappedY = Math.round(initialRect.y + finalDy);
  const snappedRect: RectBox = { x: snappedX, y: snappedY, width: w, height: h };
  const guides: CanvasGuide[] = [];

  // 3a. Edge / Center alignment guides
  const snappedXEdges = [snappedX, snappedX + w / 2, snappedX + w];
  const snappedYEdges = [snappedY, snappedY + h / 2, snappedY + h];

  for (const other of otherNodes) {
    const otherXEdges = [other.x, other.x + other.width / 2, other.x + other.width];
    for (const sx of snappedXEdges) {
      for (const ox of otherXEdges) {
        if (Math.abs(sx - ox) <= 1) {
          guides.push({
            type: 'vertical',
            pos: ox,
            start: Math.min(snappedY, other.y) - 20,
            end: Math.max(snappedY + h, other.y + other.height) + 20,
          });
        }
      }
    }

    const otherYEdges = [other.y, other.y + other.height / 2, other.y + other.height];
    for (const sy of snappedYEdges) {
      for (const oy of otherYEdges) {
        if (Math.abs(sy - oy) <= 1) {
          guides.push({
            type: 'horizontal',
            pos: oy,
            start: Math.min(snappedX, other.x) - 20,
            end: Math.max(snappedX + w, other.x + other.width) + 20,
          });
        }
      }
    }
  }

  // 3b. Horizontal Equal-Spacing guides in a line
  const GAP_TOL = 1.5;
  const emittedHorizontalPairs = new Set<string>();
  const addHorizontalSpacingPair = (a: RectBox, b: RectBox) => {
    const start = a.x + a.width;
    const end = b.x;
    const distance = Math.round(end - start);
    if (distance < MIN_SPACING_GAP) return;
    const key = `${Math.round(start)}-${Math.round(end)}`;
    if (emittedHorizontalPairs.has(key)) return;
    emittedHorizontalPairs.add(key);
    const overlapTop = Math.max(a.y, b.y);
    const overlapBottom = Math.min(a.y + a.height, b.y + b.height);
    const crossPos =
      overlapBottom > overlapTop
        ? (overlapTop + overlapBottom) / 2
        : (a.y + a.height / 2 + b.y + b.height / 2) / 2;
    guides.push({
      type: 'spacing-horizontal',
      start,
      end,
      crossPos,
      distance,
    });
  };

  const rowPeers = otherNodes.filter(
    (o) =>
      !strictlyContains(o, snappedRect) &&
      Math.min(snappedY + h, o.y + o.height) > Math.max(snappedY, o.y)
  );
  const leftChain = buildNonOverlappingLeftChain(
    rowPeers.filter((o) => o.x + o.width <= snappedX + 1),
    snappedX
  );
  const rightChain = buildNonOverlappingRightChain(
    rowPeers.filter((o) => o.x >= snappedX + w - 1),
    snappedX + w
  );
  const hChain = [...leftChain, snappedRect, ...rightChain];
  const mHIdx = leftChain.length;
  const hGaps: number[] = [];
  for (let i = 0; i < hChain.length - 1; i++) {
    hGaps.push(hChain[i + 1].x - (hChain[i].x + hChain[i].width));
  }

  // Pattern 1: M between left and right with equal gaps
  if (mHIdx > 0 && mHIdx < hChain.length - 1) {
    const gLeft = hGaps[mHIdx - 1];
    const gRight = hGaps[mHIdx];
    if (gLeft >= MIN_SPACING_GAP && Math.abs(gLeft - gRight) <= GAP_TOL) {
      addHorizontalSpacingPair(hChain[mHIdx - 1], hChain[mHIdx]);
      addHorizontalSpacingPair(hChain[mHIdx], hChain[mHIdx + 1]);
      for (let i = mHIdx - 2; i >= 0 && Math.abs(hGaps[i] - gLeft) <= GAP_TOL; i--) {
        addHorizontalSpacingPair(hChain[i], hChain[i + 1]);
      }
      for (let i = mHIdx + 1; i < hGaps.length && Math.abs(hGaps[i] - gLeft) <= GAP_TOL; i++) {
        addHorizontalSpacingPair(hChain[i], hChain[i + 1]);
      }
    }
  }
  // Pattern 2: M extends chain to the right
  if (mHIdx >= 2) {
    const gLeft = hGaps[mHIdx - 1];
    const gPrev = hGaps[mHIdx - 2];
    if (gLeft >= MIN_SPACING_GAP && Math.abs(gLeft - gPrev) <= GAP_TOL) {
      addHorizontalSpacingPair(hChain[mHIdx - 1], hChain[mHIdx]);
      for (let i = mHIdx - 2; i >= 0 && Math.abs(hGaps[i] - gLeft) <= GAP_TOL; i--) {
        addHorizontalSpacingPair(hChain[i], hChain[i + 1]);
      }
    }
  }
  // Pattern 3: M extends chain to the left
  if (mHIdx + 2 < hChain.length) {
    const gRight = hGaps[mHIdx];
    const gNext = hGaps[mHIdx + 1];
    if (gRight >= MIN_SPACING_GAP && Math.abs(gRight - gNext) <= GAP_TOL) {
      addHorizontalSpacingPair(hChain[mHIdx], hChain[mHIdx + 1]);
      for (let i = mHIdx + 1; i < hGaps.length && Math.abs(hGaps[i] - gRight) <= GAP_TOL; i++) {
        addHorizontalSpacingPair(hChain[i], hChain[i + 1]);
      }
    }
  }

  // 3c. Vertical Equal-Spacing guides in a line
  const emittedVerticalPairs = new Set<string>();
  const addVerticalSpacingPair = (a: RectBox, b: RectBox) => {
    const start = a.y + a.height;
    const end = b.y;
    const distance = Math.round(end - start);
    if (distance < MIN_SPACING_GAP) return;
    const key = `${Math.round(start)}-${Math.round(end)}`;
    if (emittedVerticalPairs.has(key)) return;
    emittedVerticalPairs.add(key);
    const overlapLeft = Math.max(a.x, b.x);
    const overlapRight = Math.min(a.x + a.width, b.x + b.width);
    const crossPos =
      overlapRight > overlapLeft
        ? (overlapLeft + overlapRight) / 2
        : (a.x + a.width / 2 + b.x + b.width / 2) / 2;
    guides.push({
      type: 'spacing-vertical',
      start,
      end,
      crossPos,
      distance,
    });
  };

  const colPeers = otherNodes.filter(
    (o) =>
      !strictlyContains(o, snappedRect) &&
      Math.min(snappedX + w, o.x + o.width) > Math.max(snappedX, o.x)
  );
  const topChain = buildNonOverlappingTopChain(
    colPeers.filter((o) => o.y + o.height <= snappedY + 1),
    snappedY
  );
  const bottomChain = buildNonOverlappingBottomChain(
    colPeers.filter((o) => o.y >= snappedY + h - 1),
    snappedY + h
  );
  const vChain = [...topChain, snappedRect, ...bottomChain];
  const mVIdx = topChain.length;
  const vGaps: number[] = [];
  for (let i = 0; i < vChain.length - 1; i++) {
    vGaps.push(vChain[i + 1].y - (vChain[i].y + vChain[i].height));
  }

  // Pattern 1: M between top and bottom
  if (mVIdx > 0 && mVIdx < vChain.length - 1) {
    const gTop = vGaps[mVIdx - 1];
    const gBottom = vGaps[mVIdx];
    if (gTop >= MIN_SPACING_GAP && Math.abs(gTop - gBottom) <= GAP_TOL) {
      addVerticalSpacingPair(vChain[mVIdx - 1], vChain[mVIdx]);
      addVerticalSpacingPair(vChain[mVIdx], vChain[mVIdx + 1]);
      for (let i = mVIdx - 2; i >= 0 && Math.abs(vGaps[i] - gTop) <= GAP_TOL; i--) {
        addVerticalSpacingPair(vChain[i], vChain[i + 1]);
      }
      for (let i = mVIdx + 1; i < vGaps.length && Math.abs(vGaps[i] - gTop) <= GAP_TOL; i++) {
        addVerticalSpacingPair(vChain[i], vChain[i + 1]);
      }
    }
  }
  // Pattern 2: M extends chain downward
  if (mVIdx >= 2) {
    const gTop = vGaps[mVIdx - 1];
    const gPrev = vGaps[mVIdx - 2];
    if (gTop >= MIN_SPACING_GAP && Math.abs(gTop - gPrev) <= GAP_TOL) {
      addVerticalSpacingPair(vChain[mVIdx - 1], vChain[mVIdx]);
      for (let i = mVIdx - 2; i >= 0 && Math.abs(vGaps[i] - gTop) <= GAP_TOL; i--) {
        addVerticalSpacingPair(vChain[i], vChain[i + 1]);
      }
    }
  }
  // Pattern 3: M extends chain upward
  if (mVIdx + 2 < vChain.length) {
    const gBottom = vGaps[mVIdx];
    const gNext = vGaps[mVIdx + 1];
    if (gBottom >= MIN_SPACING_GAP && Math.abs(gBottom - gNext) <= GAP_TOL) {
      addVerticalSpacingPair(vChain[mVIdx], vChain[mVIdx + 1]);
      for (let i = mVIdx + 1; i < vGaps.length && Math.abs(vGaps[i] - gBottom) <= GAP_TOL; i++) {
        addVerticalSpacingPair(vChain[i], vChain[i + 1]);
      }
    }
  }

  return { finalDx, finalDy, guides };
}

/**
 * Computes new (x, y, width, height) when resizing a shape from any of the 8 handles
 * (4 corners + 4 sides), with min-dimension clamping and optional smart edge snapping.
 */
export function computeResizedNodeRect(
  initRect: RectBox,
  handle: ResizeHandle,
  dx: number,
  dy: number,
  otherNodes: ReadonlyArray<RectBox>,
  options: {
    minWidth?: number;
    minHeight?: number;
    snapThreshold?: number;
    disableSnap?: boolean;
    keepAspectRatio?: boolean;
  } = {}
): { x: number; y: number; width: number; height: number; guides: AlignmentGuide[] } {
  const minW = options.minWidth ?? 50;
  const minH = options.minHeight ?? 36;
  const snapThreshold = options.snapThreshold ?? 6;

  const movesW = handle.includes('w');
  const movesE = handle.includes('e');
  const movesN = handle.includes('n');
  const movesS = handle.includes('s');

  const initRight = initRect.x + initRect.width;
  const initBottom = initRect.y + initRect.height;

  let nextX = initRect.x;
  let nextY = initRect.y;
  let nextW = initRect.width;
  let nextH = initRect.height;

  if (movesE) {
    nextW = Math.max(minW, Math.round(initRect.width + dx));
  } else if (movesW) {
    nextX = Math.min(initRight - minW, Math.round(initRect.x + dx));
    nextW = initRight - nextX;
  }

  if (movesS) {
    nextH = Math.max(minH, Math.round(initRect.height + dy));
  } else if (movesN) {
    nextY = Math.min(initBottom - minH, Math.round(initRect.y + dy));
    nextH = initBottom - nextY;
  }

  // Optional Shift aspect-ratio lock for corner handles
  if (options.keepAspectRatio && (movesW || movesE) && (movesN || movesS) && initRect.height > 0) {
    const aspect = initRect.width / initRect.height;
    const scaleX = nextW / initRect.width;
    const scaleY = nextH / initRect.height;
    if (Math.abs(scaleX - 1) >= Math.abs(scaleY - 1)) {
      nextH = Math.max(minH, Math.round(nextW / aspect));
      if (movesN) nextY = initBottom - nextH;
    } else {
      nextW = Math.max(minW, Math.round(nextH * aspect));
      if (movesW) nextX = initRight - nextW;
    }
  }

  const guides: AlignmentGuide[] = [];

  if (!options.disableSnap && otherNodes.length > 0) {
    // Snap moving X edge
    if (movesE || movesW) {
      const activeXEdge = movesE ? nextX + nextW : nextX;
      let bestDiff = snapThreshold + 1;
      let snappedEdge: number | null = null;

      for (const other of otherNodes) {
        const otherXEdges = [other.x, other.x + other.width / 2, other.x + other.width];
        for (const ox of otherXEdges) {
          const diff = Math.abs(activeXEdge - ox);
          if (diff <= snapThreshold && diff < bestDiff) {
            bestDiff = diff;
            snappedEdge = ox;
          }
        }
      }

      if (snappedEdge !== null) {
        if (movesE) {
          const candidateW = Math.round(snappedEdge - nextX);
          if (candidateW >= minW) {
            nextW = candidateW;
          }
        } else {
          const candidateX = Math.round(snappedEdge);
          if (initRight - candidateX >= minW) {
            nextX = candidateX;
            nextW = initRight - nextX;
          }
        }
      }
    }

    // Snap moving Y edge
    if (movesS || movesN) {
      const activeYEdge = movesS ? nextY + nextH : nextY;
      let bestDiff = snapThreshold + 1;
      let snappedEdge: number | null = null;

      for (const other of otherNodes) {
        const otherYEdges = [other.y, other.y + other.height / 2, other.y + other.height];
        for (const oy of otherYEdges) {
          const diff = Math.abs(activeYEdge - oy);
          if (diff <= snapThreshold && diff < bestDiff) {
            bestDiff = diff;
            snappedEdge = oy;
          }
        }
      }

      if (snappedEdge !== null) {
        if (movesS) {
          const candidateH = Math.round(snappedEdge - nextY);
          if (candidateH >= minH) {
            nextH = candidateH;
          }
        } else {
          const candidateY = Math.round(snappedEdge);
          if (initBottom - candidateY >= minH) {
            nextY = candidateY;
            nextH = initBottom - nextY;
          }
        }
      }
    }

    // Collect guides matching the snapped moving edges
    const finalXEdge = movesE ? nextX + nextW : movesW ? nextX : null;
    const finalYEdge = movesS ? nextY + nextH : movesN ? nextY : null;

    for (const other of otherNodes) {
      if (finalXEdge !== null) {
        const otherXEdges = [other.x, other.x + other.width / 2, other.x + other.width];
        for (const ox of otherXEdges) {
          if (Math.abs(finalXEdge - ox) <= 1) {
            guides.push({
              type: 'vertical',
              pos: ox,
              start: Math.min(nextY, other.y) - 20,
              end: Math.max(nextY + nextH, other.y + other.height) + 20,
            });
          }
        }
      }
      if (finalYEdge !== null) {
        const otherYEdges = [other.y, other.y + other.height / 2, other.y + other.height];
        for (const oy of otherYEdges) {
          if (Math.abs(finalYEdge - oy) <= 1) {
            guides.push({
              type: 'horizontal',
              pos: oy,
              start: Math.min(nextX, other.x) - 20,
              end: Math.max(nextX + nextW, other.x + other.width) + 20,
            });
          }
        }
      }
    }
  }

  return { x: nextX, y: nextY, width: nextW, height: nextH, guides };
}

/**
 * Evenly distributes 3 or more selected shapes along a horizontal or vertical line
 * so the gap between every consecutive pair is identical.
 */
export function distributeNodesEvenly(
  nodes: CanvasNode[],
  selectedIds: string[],
  axis: 'horizontal' | 'vertical'
): CanvasNode[] {
  const selected = nodes.filter((n) => selectedIds.includes(n.id));
  if (selected.length < 3) return nodes;

  const updates = new Map<string, { x?: number; y?: number }>();

  if (axis === 'horizontal') {
    const sorted = [...selected].sort((a, b) => a.x - b.x);
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    const totalSpan = last.x + last.width - first.x;
    const totalWidths = sorted.reduce((acc, n) => acc + n.width, 0);
    const gap = (totalSpan - totalWidths) / (sorted.length - 1);

    let cursor = first.x;
    for (let i = 0; i < sorted.length; i++) {
      const node = sorted[i];
      if (i > 0 && i < sorted.length - 1) {
        updates.set(node.id, { x: Math.round(cursor) });
      }
      cursor += node.width + gap;
    }
  } else {
    const sorted = [...selected].sort((a, b) => a.y - b.y);
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    const totalSpan = last.y + last.height - first.y;
    const totalHeights = sorted.reduce((acc, n) => acc + n.height, 0);
    const gap = (totalSpan - totalHeights) / (sorted.length - 1);

    let cursor = first.y;
    for (let i = 0; i < sorted.length; i++) {
      const node = sorted[i];
      if (i > 0 && i < sorted.length - 1) {
        updates.set(node.id, { y: Math.round(cursor) });
      }
      cursor += node.height + gap;
    }
  }

  return nodes.map((n) => {
    const patch = updates.get(n.id);
    return patch ? { ...n, ...patch } : n;
  });
}
