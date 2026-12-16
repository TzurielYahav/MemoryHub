/**
 * Smart Canvas Auto-Layout & Styling Engine for AI Agent Canvas Tools
 *
 * Supports:
 * - `flowchart_lr` (Left-to-Right topological layers)
 * - `flowchart_tb` (Top-to-Bottom topological layers)
 * - `grid` (Clean 3-column card grid)
 * - `mindmap` (Central root node with radial left/right branches)
 * - Optional exact `x, y, width, height` overrides from the AI
 * - Smart connector anchor calculation (`right->left`, `bottom->top`, etc.)
 */

import { AnchorSide, CanvasConnector, CanvasNode, CanvasShapeType } from '../types/domain';

export type CanvasLayoutMode = 'flowchart_lr' | 'flowchart_tb' | 'grid' | 'mindmap';

export interface CanvasNodeInput {
  id?: string;
  type?: CanvasShapeType;
  text: string;
  colorTheme?: 'indigo' | 'emerald' | 'amber' | 'rose' | 'sky' | 'violet' | 'slate' | 'yellow';
  fillColor?: string;
  borderColor?: string;
  textColor?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  bold?: boolean;
  fontSize?: number;
}

export interface CanvasConnectorInput {
  fromNodeId?: string;
  toNodeId?: string;
  from?: string;
  to?: string;
  source?: string;
  target?: string;
  label?: string;
  color?: string;
  style?: 'solid' | 'dashed';
  lineType?: 'straight' | 'curved' | 'orthogonal';
  arrowStart?: boolean;
  arrowEnd?: boolean;
}

const COLOR_THEMES: Record<
  NonNullable<CanvasNodeInput['colorTheme']>,
  { fill: string; border: string; text: string }
> = {
  indigo: { fill: '#EEF2FF', border: '#4F46E5', text: '#1E1B4B' },
  emerald: { fill: '#ECFDF5', border: '#10B981', text: '#064E3B' },
  amber: { fill: '#FFFBEB', border: '#F59E0B', text: '#78350F' },
  rose: { fill: '#FFF1F2', border: '#E11D48', text: '#881337' },
  sky: { fill: '#F0F9FF', border: '#0284C7', text: '#0C4A6E' },
  violet: { fill: '#F5F3FF', border: '#7C3AED', text: '#2E1065' },
  slate: { fill: '#F8FAFC', border: '#64748B', text: '#0F172A' },
  yellow: { fill: '#FEF9C3', border: '#CA8A04', text: '#713F12' },
};

const VALID_SHAPES: CanvasShapeType[] = [
  'rectangle',
  'rounded_rect',
  'circle',
  'diamond',
  'line',
  'sticky_note',
  'text',
  'image',
];

export function resolveCanvasShape(raw?: string): CanvasShapeType {
  if (raw && VALID_SHAPES.includes(raw as CanvasShapeType)) {
    return raw as CanvasShapeType;
  }
  return 'rounded_rect';
}

export function getDefaultDimensionsForShape(shape: CanvasShapeType, text: string): {
  width: number;
  height: number;
} {
  const len = text.length;
  if (shape === 'diamond') return { width: 170, height: 110 };
  if (shape === 'circle') return { width: 130, height: 130 };
  if (shape === 'line') return { width: 220, height: 24 };
  if (shape === 'sticky_note') return { width: 200, height: 140 };
  if (shape === 'text') return { width: Math.max(160, Math.min(300, len * 8 + 40)), height: 52 };
  const width = len > 45 ? 240 : 200;
  const height = len > 80 ? 110 : 84;
  return { width, height };
}

export function createStyledCanvasNode(
  input: CanvasNodeInput,
  fallbackId: string,
  zIndex: number
): CanvasNode {
  const type = resolveCanvasShape(input.type);
  const themeKey =
    input.colorTheme && COLOR_THEMES[input.colorTheme]
      ? input.colorTheme
      : type === 'sticky_note'
      ? 'yellow'
      : type === 'diamond'
      ? 'amber'
      : 'indigo';
  const theme = COLOR_THEMES[themeKey];
  const dims = getDefaultDimensionsForShape(type, input.text || '');

  return {
    id: (input.id || '').trim() || fallbackId,
    type,
    x: typeof input.x === 'number' && Number.isFinite(input.x) ? input.x : 120,
    y: typeof input.y === 'number' && Number.isFinite(input.y) ? input.y : 120,
    width:
      typeof input.width === 'number' && input.width >= (type === 'line' ? 24 : 60)
        ? input.width
        : dims.width,
    height:
      typeof input.height === 'number' && input.height >= (type === 'line' ? 24 : 40)
        ? input.height
        : dims.height,
    text: type === 'line' ? '' : String(input.text || ''),
    fillColor:
      input.fillColor || (type === 'text' || type === 'line' ? 'transparent' : theme.fill),
    borderColor: input.borderColor || (type === 'text' ? 'transparent' : theme.border),
    borderStyle: type === 'text' ? 'none' : 'solid',
    borderWidth: type === 'text' ? 0 : type === 'line' ? 3 : 2,
    textColor: input.textColor || theme.text,
    fontSize: typeof input.fontSize === 'number' ? input.fontSize : 14,
    textAlign: 'center',
    verticalAlign: 'center',
    bold: input.bold ?? (type === 'diamond' || zIndex === 1),
    ...(type === 'line'
      ? {
          lineStart: { rx: 0, ry: 0.5 },
          lineEnd: { rx: 1, ry: 0.5 },
        }
      : {}),
    zIndex,
  };
}

export function computeBestAnchors(
  from: CanvasNode,
  to: CanvasNode
): { fromAnchor: AnchorSide; toAnchor: AnchorSide } {
  const fromCx = from.x + from.width / 2;
  const fromCy = from.y + from.height / 2;
  const toCx = to.x + to.width / 2;
  const toCy = to.y + to.height / 2;
  const dx = toCx - fromCx;
  const dy = toCy - fromCy;

  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0
      ? { fromAnchor: 'right', toAnchor: 'left' }
      : { fromAnchor: 'left', toAnchor: 'right' };
  }
  return dy >= 0
    ? { fromAnchor: 'bottom', toAnchor: 'top' }
    : { fromAnchor: 'top', toAnchor: 'bottom' };
}

/**
 * Computes clean non-overlapping positions for nodes using the requested layout mode.
 * Nodes whose IDs are in `pinnedIds` keep their explicit x/y coordinates.
 */
export function applyCanvasAutoLayout(
  nodes: CanvasNode[],
  connectors: Array<{ fromNodeId: string; toNodeId: string }>,
  layout: CanvasLayoutMode = 'flowchart_lr',
  pinnedIds: Set<string> = new Set()
): CanvasNode[] {
  if (nodes.length === 0) return [];
  const next = nodes.map((n) => ({ ...n }));
  const nodeIds = new Set(next.map((n) => n.id));

  if (layout === 'grid') {
    const cols = Math.min(3, Math.max(1, Math.ceil(Math.sqrt(next.length))));
    const gapX = 260;
    const gapY = 145;
    next.forEach((node, idx) => {
      if (pinnedIds.has(node.id)) return;
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      node.x = 80 + col * gapX;
      node.y = 80 + row * gapY;
    });
    return next;
  }

  if (layout === 'mindmap') {
    const centerX = 440;
    const centerY = 260;
    const root = next[0];
    if (!pinnedIds.has(root.id)) {
      root.x = centerX - root.width / 2;
      root.y = centerY - root.height / 2;
    }

    const others = next.slice(1);
    const leftSide = others.filter((_, idx) => idx % 2 === 1);
    const rightSide = others.filter((_, idx) => idx % 2 === 0);

    const placeColumn = (colNodes: CanvasNode[], xPos: number) => {
      const gapY = 125;
      const totalH = (colNodes.length - 1) * gapY;
      const startY = Math.max(60, centerY - totalH / 2 - 42);
      colNodes.forEach((n, i) => {
        if (pinnedIds.has(n.id)) return;
        n.x = xPos;
        n.y = startY + i * gapY;
      });
    };

    placeColumn(rightSide, centerX + 210);
    placeColumn(leftSide, Math.max(40, centerX - 410));
    return next;
  }

  // Topological BFS layering for flowchart_lr and flowchart_tb
  const adj = new Map<string, string[]>();
  const inDegree = new Map<string, number>();
  for (const n of next) {
    adj.set(n.id, []);
    inDegree.set(n.id, 0);
  }
  for (const c of connectors) {
    if (nodeIds.has(c.fromNodeId) && nodeIds.has(c.toNodeId) && c.fromNodeId !== c.toNodeId) {
      adj.get(c.fromNodeId)!.push(c.toNodeId);
      inDegree.set(c.toNodeId, (inDegree.get(c.toNodeId) || 0) + 1);
    }
  }

  const levelMap = new Map<string, number>();
  const queue: string[] = [];
  for (const n of next) {
    if ((inDegree.get(n.id) || 0) === 0) {
      levelMap.set(n.id, 0);
      queue.push(n.id);
    }
  }
  if (queue.length === 0) {
    levelMap.set(next[0].id, 0);
    queue.push(next[0].id);
  }

  let qi = 0;
  while (qi < queue.length) {
    const cur = queue[qi++];
    const curLv = levelMap.get(cur) || 0;
    for (const nxt of adj.get(cur) || []) {
      const candidate = curLv + 1;
      if (!levelMap.has(nxt) || candidate > levelMap.get(nxt)!) {
        if (candidate < next.length) {
          levelMap.set(nxt, candidate);
          queue.push(nxt);
        }
      }
    }
  }

  // Assign any disconnected/cyclic nodes sequentially
  let fallbackLv = Math.max(0, ...Array.from(levelMap.values()));
  for (const n of next) {
    if (!levelMap.has(n.id)) {
      levelMap.set(n.id, fallbackLv);
      fallbackLv = Math.min(fallbackLv + 1, next.length);
    }
  }

  const layers = new Map<number, CanvasNode[]>();
  for (const n of next) {
    const lv = levelMap.get(n.id) || 0;
    const arr = layers.get(lv) || [];
    arr.push(n);
    layers.set(lv, arr);
  }

  const sortedLayerKeys = Array.from(layers.keys()).sort((a, b) => a - b);

  if (layout === 'flowchart_tb') {
    const gapX = 250;
    const gapY = 150;
    const maxLayerWidth = Math.max(...Array.from(layers.values()).map((arr) => arr.length));
    const totalCanvasW = Math.max(600, maxLayerWidth * gapX);

    sortedLayerKeys.forEach((lv, rowIdx) => {
      const group = layers.get(lv)!;
      const rowW = (group.length - 1) * gapX;
      const startX = Math.max(80, (totalCanvasW - rowW) / 2 - 100);
      group.forEach((n, colIdx) => {
        if (pinnedIds.has(n.id)) return;
        n.x = startX + colIdx * gapX;
        n.y = 70 + rowIdx * gapY;
      });
    });
  } else {
    // flowchart_lr
    const gapX = 270;
    const gapY = 135;
    const maxLayerHeight = Math.max(...Array.from(layers.values()).map((arr) => arr.length));
    const totalCanvasH = Math.max(420, maxLayerHeight * gapY);

    sortedLayerKeys.forEach((lv, colIdx) => {
      const group = layers.get(lv)!;
      const colH = (group.length - 1) * gapY;
      const startY = Math.max(70, (totalCanvasH - colH) / 2 - 42);
      group.forEach((n, rowIdx) => {
        if (pinnedIds.has(n.id)) return;
        n.x = 70 + colIdx * gapX;
        n.y = startY + rowIdx * gapY;
      });
    });
  }

  return next;
}

/**
 * Finds a clean non-overlapping position for a single newly added node on an existing canvas.
 */
export function findNonOverlappingPosition(
  existingNodes: CanvasNode[],
  width: number,
  height: number,
  nearNodeId?: string
): { x: number; y: number } {
  if (existingNodes.length === 0) {
    return { x: 100, y: 100 };
  }

  const anchor = nearNodeId ? existingNodes.find((n) => n.id === nearNodeId) : undefined;
  if (anchor) {
    const candidate = { x: anchor.x + anchor.width + 70, y: anchor.y };
    const overlaps = existingNodes.some(
      (n) =>
        candidate.x < n.x + n.width + 20 &&
        candidate.x + width + 20 > n.x &&
        candidate.y < n.y + n.height + 20 &&
        candidate.y + height + 20 > n.y
    );
    if (!overlaps) return candidate;
  }

  const maxY = Math.max(...existingNodes.map((n) => n.y + n.height));
  const minX = Math.min(...existingNodes.map((n) => n.x));
  return { x: Math.max(60, minX), y: maxY + 60 };
}

export function buildCanvasGraphFromInputs(options: {
  nodeInputs: CanvasNodeInput[];
  connectorInputs?: CanvasConnectorInput[];
  layout?: CanvasLayoutMode;
}): { nodes: CanvasNode[]; connectors: CanvasConnector[] } {
  const layout: CanvasLayoutMode = options.layout || 'flowchart_lr';
  const pinnedIds = new Set<string>();
  const ts = Date.now();

  const rawNodes = options.nodeInputs.map((ni, idx) => {
    const node = createStyledCanvasNode(ni, `node-${ts}-${idx + 1}`, idx + 1);
    if (typeof ni.x === 'number' && typeof ni.y === 'number') {
      pinnedIds.add(node.id);
    }
    return node;
  });

  const resolveEndpointNode = (rawRef?: string): CanvasNode | undefined => {
    const ref = String(rawRef || '').trim();
    if (!ref) return undefined;
    const lower = ref.toLowerCase();

    // 1. Exact ID match
    const byId = rawNodes.find((n) => n.id.toLowerCase() === lower);
    if (byId) return byId;

    // 2. Exact text match
    const byExactText = rawNodes.find((n) => n.text.toLowerCase() === lower);
    if (byExactText) return byExactText;

    // 3. Partial substring match on text (e.g. "Preprocessor" -> "1. Preprocessor (cpp)...")
    const bySubstr = rawNodes.find(
      (n) => n.text.toLowerCase().includes(lower) || lower.includes(n.text.toLowerCase())
    );
    if (bySubstr) return bySubstr;

    // 4. Numeric or n1/node-1 index match
    const numMatch = /^(?:n|node[-_]?)?(\d+)$/i.exec(ref);
    if (numMatch) {
      const idx = parseInt(numMatch[1], 10);
      if (idx >= 1 && idx <= rawNodes.length) return rawNodes[idx - 1];
      if (idx === 0 && rawNodes.length > 0) return rawNodes[0];
    }

    return undefined;
  };

  const resolvedConnectorRefs = (options.connectorInputs || [])
    .map((ci) => {
      const fromRef = ci.fromNodeId || ci.from || ci.source;
      const toRef = ci.toNodeId || ci.to || ci.target;
      const fromNode = resolveEndpointNode(fromRef);
      const toNode = resolveEndpointNode(toRef);
      if (!fromNode || !toNode || fromNode.id === toNode.id) return null;
      return { ci, fromId: fromNode.id, toId: toNode.id };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));

  const positionedNodes = applyCanvasAutoLayout(
    rawNodes,
    resolvedConnectorRefs.map((r) => ({ fromNodeId: r.fromId, toNodeId: r.toId })),
    layout,
    pinnedIds
  );

  const nodeMap = new Map(positionedNodes.map((n) => [n.id, n]));
  const connectors: CanvasConnector[] = resolvedConnectorRefs.map((r, idx) => {
    const from = nodeMap.get(r.fromId)!;
    const to = nodeMap.get(r.toId)!;
    const anchors = computeBestAnchors(from, to);
    return {
      id: `conn-${ts}-${idx + 1}`,
      fromNodeId: from.id,
      toNodeId: to.id,
      fromAnchor: anchors.fromAnchor,
      toAnchor: anchors.toAnchor,
      label: r.ci.label,
      color: r.ci.color || '#6366F1',
      style: r.ci.style === 'dashed' ? 'dashed' : 'solid',
      lineType:
        r.ci.lineType ||
        (layout === 'mindmap' ? 'curved' : 'orthogonal'),
      arrowStart: Boolean(r.ci.arrowStart),
      arrowEnd: r.ci.arrowEnd !== false,
    };
  });

  return { nodes: positionedNodes, connectors };
}
