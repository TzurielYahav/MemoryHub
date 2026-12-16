import { describe, it, expect } from 'vitest';
import {
  SpacingGuide,
  buildLineBoundsFromEndpoints,
  computeDragSnapAndGuides,
  computeResizedNodeRect,
  distributeNodesEvenly,
  getLineWorldEndpoints,
  getNextFrontZIndex,
  snapLineEndpoint,
} from '../canvasGeometry';
import { CanvasNode } from '../../types/domain';

function makeNode(overrides: Partial<CanvasNode> = {}): CanvasNode {
  return {
    id: 'n1',
    type: 'rounded_rect',
    x: 0,
    y: 0,
    width: 100,
    height: 60,
    text: 'Box',
    fillColor: '#EEF2FF',
    borderColor: '#4F46E5',
    borderStyle: 'solid',
    borderWidth: 2,
    textColor: '#1E1B4B',
    fontSize: 14,
    textAlign: 'center',
    zIndex: 1,
    ...overrides,
  };
}

describe('canvasGeometry', () => {
  describe('getNextFrontZIndex', () => {
    it('returns 1 for empty canvas', () => {
      expect(getNextFrontZIndex([])).toBe(1);
    });

    it('returns strictly greater than highest zIndex even when nodes were deleted or reordered', () => {
      const nodes = [
        makeNode({ id: 'a', zIndex: 2 }),
        makeNode({ id: 'b', zIndex: 15 }),
        makeNode({ id: 'c', zIndex: 7 }),
      ];
      expect(getNextFrontZIndex(nodes)).toBe(16);
    });
  });

  describe('line endpoint geometry', () => {
    it('builds horizontal line bounds with minimum box thickness and preserves endpoints', () => {
      const bounds = buildLineBoundsFromEndpoints({ x: 100, y: 200 }, { x: 320, y: 200 });
      expect(bounds.x).toBe(100);
      expect(bounds.width).toBe(220);
      expect(bounds.height).toBe(24);
      const pts = getLineWorldEndpoints({ ...makeNode({ type: 'line' }), ...bounds });
      expect(pts.p1).toEqual({ x: 100, y: 200 });
      expect(pts.p2).toEqual({ x: 320, y: 200 });
    });

    it('builds diagonal line bounds accurately', () => {
      const bounds = buildLineBoundsFromEndpoints({ x: 50, y: 250 }, { x: 250, y: 100 });
      expect(bounds.x).toBe(50);
      expect(bounds.y).toBe(100);
      expect(bounds.width).toBe(200);
      expect(bounds.height).toBe(150);
      expect(bounds.lineStart).toEqual({ rx: 0, ry: 1 });
      expect(bounds.lineEnd).toEqual({ rx: 1, ry: 0 });
    });

    it('snaps near-horizontal line endpoints to exact horizontal and Shift to 45 deg', () => {
      expect(snapLineEndpoint({ x: 100, y: 100 }, { x: 250, y: 104 }, false)).toEqual({
        x: 250,
        y: 100,
      });
      const diag = snapLineEndpoint({ x: 0, y: 0 }, { x: 100, y: 92 }, true);
      expect(Math.abs(diag.x - diag.y)).toBeLessThanOrEqual(1);
    });
  });

  describe('computeResizedNodeRect (8-way corner and side resizing)', () => {
    const init = { x: 100, y: 100, width: 200, height: 100 };

    it('resizes from all 4 sides correctly', () => {
      // Right (e)
      const e = computeResizedNodeRect(init, 'e', 40, 20, []);
      expect({ x: e.x, y: e.y, width: e.width, height: e.height }).toEqual({
        x: 100,
        y: 100,
        width: 240,
        height: 100,
      });

      // Left (w)
      const w = computeResizedNodeRect(init, 'w', -30, 15, []);
      expect({ x: w.x, y: w.y, width: w.width, height: w.height }).toEqual({
        x: 70,
        y: 100,
        width: 230,
        height: 100,
      });

      // Bottom (s)
      const s = computeResizedNodeRect(init, 's', 15, 50, []);
      expect({ x: s.x, y: s.y, width: s.width, height: s.height }).toEqual({
        x: 100,
        y: 100,
        width: 200,
        height: 150,
      });

      // Top (n)
      const n = computeResizedNodeRect(init, 'n', 10, -25, []);
      expect({ x: n.x, y: n.y, width: n.width, height: n.height }).toEqual({
        x: 100,
        y: 75,
        width: 200,
        height: 125,
      });
    });

    it('resizes from all 4 corners and clamps to minimum size', () => {
      const nw = computeResizedNodeRect(init, 'nw', 20, 10, []);
      expect({ x: nw.x, y: nw.y, width: nw.width, height: nw.height }).toEqual({
        x: 120,
        y: 110,
        width: 180,
        height: 90,
      });

      const ne = computeResizedNodeRect(init, 'ne', 30, -20, []);
      expect({ x: ne.x, y: ne.y, width: ne.width, height: ne.height }).toEqual({
        x: 100,
        y: 80,
        width: 230,
        height: 120,
      });

      const sw = computeResizedNodeRect(init, 'sw', -40, 30, []);
      expect({ x: sw.x, y: sw.y, width: sw.width, height: sw.height }).toEqual({
        x: 60,
        y: 100,
        width: 240,
        height: 130,
      });

      // Clamp when dragging past opposite edge
      const clamped = computeResizedNodeRect(init, 'nw', 500, 500, [], {
        minWidth: 50,
        minHeight: 36,
      });
      expect(clamped.width).toBe(50);
      expect(clamped.height).toBe(36);
      expect(clamped.x + clamped.width).toBe(init.x + init.width);
      expect(clamped.y + clamped.height).toBe(init.y + init.height);
    });

    it('snaps moved left/top edges to other shapes during resize', () => {
      const other = { x: 75, y: 78, width: 100, height: 60 };
      const res = computeResizedNodeRect(init, 'nw', -23, -20, [other]);
      expect(res.x).toBe(75);
      expect(res.y).toBe(78);
      expect(res.guides.some((g) => g.type === 'vertical' && g.pos === 75)).toBe(true);
      expect(res.guides.some((g) => g.type === 'horizontal' && g.pos === 78)).toBe(true);
    });
  });

  describe('computeDragSnapAndGuides (equal spacing in a line)', () => {
    it('snaps a 3rd shape to the same horizontal distance after two shapes in a row', () => {
      const a = { x: 0, y: 100, width: 100, height: 60 }; // right = 100
      const b = { x: 140, y: 100, width: 100, height: 60 }; // gap = 40, right = 240
      const movingInit = { x: 200, y: 100, width: 100, height: 60 };

      // Proposed x = 283 -> target equal-spacing x = 240 + 40 = 280 (diff = 3 <= 6)
      const res = computeDragSnapAndGuides(movingInit, 83, 0, [a, b]);
      expect(Math.round(movingInit.x + res.finalDx)).toBe(280);

      const spacingGuides = res.guides.filter(
        (g): g is SpacingGuide => g.type === 'spacing-horizontal'
      );
      expect(spacingGuides).toHaveLength(2);
      expect(spacingGuides.every((g) => g.distance === 40)).toBe(true);
    });

    it('snaps a middle shape to exact equal distance between left and right shapes', () => {
      const left = { x: 0, y: 100, width: 100, height: 60 }; // right = 100
      const right = { x: 300, y: 100, width: 100, height: 60 }; // left = 300 -> avail 200, width 100 => gap 50 => target x = 150
      const movingInit = { x: 100, y: 100, width: 100, height: 60 };

      const res = computeDragSnapAndGuides(movingInit, 47, 0, [left, right]);
      expect(Math.round(movingInit.x + res.finalDx)).toBe(150);

      const spacingGuides = res.guides.filter(
        (g): g is SpacingGuide => g.type === 'spacing-horizontal'
      );
      expect(spacingGuides).toHaveLength(2);
      expect(spacingGuides.every((g) => g.distance === 50)).toBe(true);
    });

    it('snaps a 3rd shape to the same vertical distance in a column', () => {
      const top = { x: 100, y: 0, width: 120, height: 60 }; // bottom = 60
      const mid = { x: 100, y: 90, width: 120, height: 60 }; // gap = 30, bottom = 150
      const movingInit = { x: 100, y: 150, width: 120, height: 60 };

      // Proposed y = 184 -> target equal-spacing y = 150 + 30 = 180 (diff = 4 <= 6)
      const res = computeDragSnapAndGuides(movingInit, 0, 34, [top, mid]);
      expect(Math.round(movingInit.y + res.finalDy)).toBe(180);

      const spacingGuides = res.guides.filter(
        (g): g is SpacingGuide => g.type === 'spacing-vertical'
      );
      expect(spacingGuides).toHaveLength(2);
      expect(spacingGuides.every((g) => g.distance === 30)).toBe(true);
    });
  });

  describe('distributeNodesEvenly', () => {
    it('equalizes horizontal gaps between 3+ selected shapes', () => {
      const nodes = [
        makeNode({ id: 'a', x: 0, width: 100 }),
        makeNode({ id: 'b', x: 110, width: 100 }),
        makeNode({ id: 'c', x: 300, width: 100 }),
      ];
      const distributed = distributeNodesEvenly(nodes, ['a', 'b', 'c'], 'horizontal');
      const byId = Object.fromEntries(distributed.map((n) => [n.id, n]));
      expect(byId.a.x).toBe(0);
      expect(byId.b.x).toBe(150);
      expect(byId.c.x).toBe(300);
    });
  });
});
