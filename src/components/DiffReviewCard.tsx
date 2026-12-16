import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCheck,
  X,
  FileText,
  GitCompare,
  History,
  ExternalLink,
  Eye,
  LayoutGrid,
} from 'lucide-react';
import {
  AgentDiffBlockChange,
  AgentEditProposal,
  CanvasConnector,
  CanvasNode,
  PageBlock,
} from '../types/domain';
import { useWorkspace } from '../context/WorkspaceContext';
import { detectTextDirection } from '../i18n/translations';

interface DiffReviewCardProps {
  proposal: AgentEditProposal;
  defaultOpenModal?: boolean;
}

function getSvgAnchorPoint(node: CanvasNode, side: string): { x: number; y: number } {
  if (side === 'top') return { x: node.x + node.width / 2, y: node.y };
  if (side === 'bottom') return { x: node.x + node.width / 2, y: node.y + node.height };
  if (side === 'left') return { x: node.x, y: node.y + node.height / 2 };
  if (side === 'right') return { x: node.x + node.width, y: node.y + node.height / 2 };
  return { x: node.x + node.width / 2, y: node.y + node.height / 2 };
}

const CanvasSvgPreview: React.FC<{
  nodes: CanvasNode[];
  connectors: CanvasConnector[];
  viewBox: { x: number; y: number; w: number; h: number };
  markerId: string;
  highlightByNodeId: Map<string, 'added' | 'modified' | 'deleted'>;
}> = ({ nodes, connectors, viewBox, markerId, highlightByNodeId }) => {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));

  return (
    <svg
      viewBox={`${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}`}
      className="w-full h-[340px] bg-slate-50 dark:bg-slate-950/60 rounded-xl border border-slate-200 dark:border-slate-800"
      preserveAspectRatio="xMidYMid meet"
    >
      <defs>
        <marker
          id={markerId}
          viewBox="0 0 10 10"
          refX="8"
          refY="5"
          markerWidth="6"
          markerHeight="6"
          orient="auto-start-reverse"
        >
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#6366F1" />
        </marker>
      </defs>

      {/* Connectors */}
      {connectors.map((c) => {
        const f = nodeMap.get(c.fromNodeId);
        const t = nodeMap.get(c.toNodeId);
        if (!f || !t) return null;
        const p1 = getSvgAnchorPoint(f, c.fromAnchor);
        const p2 = getSvgAnchorPoint(t, c.toAnchor);
        const mx = (p1.x + p2.x) / 2;
        const my = (p1.y + p2.y) / 2;
        return (
          <g key={c.id}>
            <line
              x1={p1.x}
              y1={p1.y}
              x2={p2.x}
              y2={p2.y}
              stroke={c.color || '#6366F1'}
              strokeWidth={2}
              strokeDasharray={c.style === 'dashed' ? '6 4' : undefined}
              markerEnd={c.arrowEnd ? `url(#${markerId})` : undefined}
            />
            {c.label && (
              <text
                x={mx}
                y={my - 6}
                textAnchor="middle"
                fontSize={11}
                fill="#475569"
                fontWeight={600}
              >
                {c.label}
              </text>
            )}
          </g>
        );
      })}

      {/* Nodes */}
      {nodes.map((node) => {
        const hl = highlightByNodeId.get(node.id);
        const ringColor =
          hl === 'added'
            ? '#10B981'
            : hl === 'modified'
            ? '#F59E0B'
            : hl === 'deleted'
            ? '#E11D48'
            : null;
        const cx = node.x + node.width / 2;
        const cy = node.y + node.height / 2;
        const label = node.text.length > 36 ? `${node.text.slice(0, 36)}…` : node.text;

        return (
          <g key={node.id}>
            {ringColor && (
              <rect
                x={node.x - 5}
                y={node.y - 5}
                width={node.width + 10}
                height={node.height + 10}
                rx={12}
                fill="none"
                stroke={ringColor}
                strokeWidth={3}
                strokeDasharray={hl === 'deleted' ? '6 4' : undefined}
              />
            )}
            {node.type === 'circle' ? (
              <ellipse
                cx={cx}
                cy={cy}
                rx={node.width / 2}
                ry={node.height / 2}
                fill={node.fillColor || '#EEF2FF'}
                stroke={node.borderColor || '#4F46E5'}
                strokeWidth={node.borderWidth || 2}
              />
            ) : node.type === 'diamond' ? (
              <polygon
                points={`${cx},${node.y} ${node.x + node.width},${cy} ${cx},${node.y + node.height} ${node.x},${cy}`}
                fill={node.fillColor || '#FFFBEB'}
                stroke={node.borderColor || '#F59E0B'}
                strokeWidth={node.borderWidth || 2}
              />
            ) : node.type === 'line' ? (
              <line
                x1={node.x + (node.lineStart?.rx ?? 0) * node.width}
                y1={node.y + (node.lineStart?.ry ?? 0.5) * node.height}
                x2={node.x + (node.lineEnd?.rx ?? 1) * node.width}
                y2={node.y + (node.lineEnd?.ry ?? 0.5) * node.height}
                stroke={node.borderColor || '#4F46E5'}
                strokeWidth={Math.max(2, node.borderWidth || 3)}
                strokeLinecap="round"
                strokeDasharray={
                  node.borderStyle === 'dashed'
                    ? '8 5'
                    : node.borderStyle === 'dotted'
                    ? '2 5'
                    : undefined
                }
              />
            ) : (
              <rect
                x={node.x}
                y={node.y}
                width={node.width}
                height={node.height}
                rx={node.type === 'rounded_rect' ? 12 : node.type === 'sticky_note' ? 4 : 2}
                fill={node.fillColor || '#EEF2FF'}
                stroke={node.borderColor || '#4F46E5'}
                strokeWidth={node.borderWidth ?? 2}
              />
            )}
            <text
              x={cx}
              y={cy + 4}
              textAnchor="middle"
              fontSize={Math.min(13, node.fontSize || 13)}
              fontWeight={node.bold ? 700 : 500}
              fill={node.textColor || '#1E1B4B'}
            >
              {label}
            </text>
          </g>
        );
      })}
    </svg>
  );
};

const BLOCK_TYPE_BADGE: Record<string, string> = {
  heading1: 'H1',
  heading2: 'H2',
  heading3: 'H3',
  paragraph: 'PARA',
  bullet: 'BULLET',
  numbered: 'NUM',
  todo: 'TODO',
  callout: 'CALLOUT',
  code: 'CODE',
  divider: 'DIVIDER',
  table: 'TABLE',
};

/**
 * Simple word-level LCS diff so modified blocks highlight exact removed/added words
 * on the left (Before) and right (After) panes, similar to an IDE diff viewer.
 */
function computeWordDiff(before: string, after: string): {
  beforeTokens: Array<{ text: string; removed?: boolean }>;
  afterTokens: Array<{ text: string; added?: boolean }>;
} {
  const a = before.split(/(\s+)/);
  const b = after.split(/(\s+)/);

  // Guard against very large blocks to keep diff instant
  if (a.length * b.length > 40000) {
    return {
      beforeTokens: [{ text: before, removed: true }],
      afterTokens: [{ text: after, added: true }],
    };
  }

  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const beforeTokens: Array<{ text: string; removed?: boolean }> = [];
  const afterTokens: Array<{ text: string; added?: boolean }> = [];

  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      beforeTokens.push({ text: a[i] });
      afterTokens.push({ text: b[j] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      beforeTokens.push({ text: a[i], removed: true });
      i++;
    } else {
      afterTokens.push({ text: b[j], added: true });
      j++;
    }
  }
  while (i < m) {
    beforeTokens.push({ text: a[i], removed: true });
    i++;
  }
  while (j < n) {
    afterTokens.push({ text: b[j], added: true });
    j++;
  }

  return { beforeTokens, afterTokens };
}

type DiffRow =
  | { kind: 'unchanged'; block: PageBlock; lineNo: number }
  | { kind: 'change'; change: AgentDiffBlockChange; lineNo: number };

export const DiffReviewCard: React.FC<DiffReviewCardProps> = ({
  proposal,
  defaultOpenModal = false,
}) => {
  const { state, applyEditProposalDecision, navigateToItem } = useWorkspace();
  const [isModalOpen, setIsModalOpen] = useState(defaultOpenModal);
  const [showFullContext, setShowFullContext] = useState(true);
  const [selectedBlocks, setSelectedBlocks] = useState<Record<string, boolean>>(() => {
    const map: Record<string, boolean> = {};
    proposal.blockChanges.forEach((bc) => {
      map[bc.blockId] = bc.accepted ?? true;
    });
    return map;
  });

  const isPending = proposal.status === 'pending';
  const isNewFile = Boolean(proposal.isNewFile);
  const isCanvasProposal = proposal.targetType === 'canvas' && Boolean(proposal.afterCanvasState);
  const targetPage = useMemo(
    () => state.pages.find((p) => p.id === proposal.targetId),
    [state.pages, proposal.targetId]
  );

  const stats = useMemo(() => {
    let added = 0;
    let modified = 0;
    let deleted = 0;
    if (isCanvasProposal && proposal.canvasChangeSummary) {
      for (const ch of proposal.canvasChangeSummary) {
        if (ch.changeType === 'added') added++;
        else if (ch.changeType === 'deleted') deleted++;
        else if (ch.changeType === 'modified') modified++;
      }
      return { added, modified, deleted };
    }
    for (const bc of proposal.blockChanges) {
      if (bc.changeType === 'added') added++;
      else if (bc.changeType === 'deleted') deleted++;
      else if (bc.changeType === 'modified') modified++;
    }
    return { added, modified, deleted };
  }, [isCanvasProposal, proposal.canvasChangeSummary, proposal.blockChanges]);

  const canvasDiffViewMeta = useMemo(() => {
    if (!isCanvasProposal || !proposal.beforeCanvasState || !proposal.afterCanvasState) {
      return null;
    }
    const allNodes = [
      ...proposal.beforeCanvasState.nodes,
      ...proposal.afterCanvasState.nodes,
    ];
    let minX = 0;
    let minY = 0;
    let maxX = 800;
    let maxY = 500;
    if (allNodes.length > 0) {
      minX = Math.min(...allNodes.map((n) => n.x)) - 50;
      minY = Math.min(...allNodes.map((n) => n.y)) - 50;
      maxX = Math.max(...allNodes.map((n) => n.x + n.width)) + 50;
      maxY = Math.max(...allNodes.map((n) => n.y + n.height)) + 50;
    }
    const beforeHl = new Map<string, 'added' | 'modified' | 'deleted'>();
    const afterHl = new Map<string, 'added' | 'modified' | 'deleted'>();
    for (const ch of proposal.canvasChangeSummary || []) {
      if (ch.kind !== 'node') continue;
      if (ch.changeType === 'deleted') beforeHl.set(ch.id, 'deleted');
      if (ch.changeType === 'added') afterHl.set(ch.id, 'added');
      if (ch.changeType === 'modified') {
        beforeHl.set(ch.id, 'modified');
        afterHl.set(ch.id, 'modified');
      }
    }
    return {
      viewBox: {
        x: minX,
        y: minY,
        w: Math.max(400, maxX - minX),
        h: Math.max(260, maxY - minY),
      },
      beforeHl,
      afterHl,
    };
  }, [isCanvasProposal, proposal.beforeCanvasState, proposal.afterCanvasState, proposal.canvasChangeSummary]);

  const selectedCount = useMemo(
    () => Object.values(selectedBlocks).filter(Boolean).length,
    [selectedBlocks]
  );

  // Close modal on Escape
  useEffect(() => {
    if (!isModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsModalOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isModalOpen]);

  // Build aligned side-by-side rows (either full document context or changed blocks only)
  const diffRows: DiffRow[] = useMemo(() => {
    if (!showFullContext || !targetPage || !isPending) {
      return proposal.blockChanges.map((change, idx) => ({
        kind: 'change' as const,
        change,
        lineNo: idx + 1,
      }));
    }

    const rows: DiffRow[] = [];
    const changeByBlockId = new Map<string, AgentDiffBlockChange>();
    for (const bc of proposal.blockChanges) {
      if (bc.changeType === 'modified' || bc.changeType === 'deleted') {
        changeByBlockId.set(bc.blockId, bc);
      }
    }

    let lineNo = 1;
    const existingIds = new Set(targetPage.blocks.map((b) => b.id));

    for (const blk of targetPage.blocks) {
      const ch = changeByBlockId.get(blk.id);
      if (ch) {
        rows.push({ kind: 'change', change: ch, lineNo: lineNo++ });
      } else {
        rows.push({ kind: 'unchanged', block: blk, lineNo: lineNo++ });
      }

      // Insert any added blocks anchored after this block
      for (const addedAfter of proposal.blockChanges) {
        if (addedAfter.changeType === 'added' && addedAfter.insertAfterBlockId === blk.id) {
          rows.push({ kind: 'change', change: addedAfter, lineNo: lineNo++ });
        }
      }
    }

    // Append added blocks at the end
    for (const addedEnd of proposal.blockChanges) {
      if (
        addedEnd.changeType === 'added' &&
        (!addedEnd.insertAfterBlockId || !existingIds.has(addedEnd.insertAfterBlockId))
      ) {
        rows.push({ kind: 'change', change: addedEnd, lineNo: lineNo++ });
      }
    }

    return rows;
  }, [showFullContext, targetPage, isPending, proposal.blockChanges]);

  const toggleBlock = (blockId: string) => {
    if (!isPending) return;
    setSelectedBlocks((prev) => ({ ...prev, [blockId]: !prev[blockId] }));
  };

  const handleAcceptAll = () => {
    applyEditProposalDecision(proposal.id, 'accept_all');
    setIsModalOpen(false);
  };

  const handleAcceptSelected = () => {
    const ids = Object.entries(selectedBlocks)
      .filter(([, checked]) => checked)
      .map(([id]) => id);
    if (ids.length === 0) return;
    applyEditProposalDecision(proposal.id, 'accept_selected', ids);
    setIsModalOpen(false);
  };

  const handleReject = () => {
    applyEditProposalDecision(proposal.id, 'reject');
    setIsModalOpen(false);
  };

  return (
    <>
      {/* Antigravity-Style Compact Inline File-Change Card in Chat */}
      <div className="rounded-xl border border-indigo-200/90 dark:border-indigo-800/80 bg-white dark:bg-slate-900 shadow-2xs overflow-hidden my-2">
        <div className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 bg-indigo-50/50 dark:bg-indigo-950/30 border-b border-indigo-100 dark:border-indigo-900/60">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-indigo-600 text-white flex items-center justify-center shrink-0">
              {isCanvasProposal ? (
                <LayoutGrid className="w-3.5 h-3.5" />
              ) : (
                <FileText className="w-3.5 h-3.5" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                {proposal.origin === 'routine' && (
                  <span className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/80 text-amber-800 dark:text-amber-300 text-[9px] font-bold uppercase tracking-wider shrink-0">
                    ⚡ Routine{proposal.routineName ? `: ${proposal.routineName}` : ''}
                  </span>
                )}
                {isNewFile && (
                  <span className="px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[9px] font-bold uppercase tracking-wider shrink-0">
                    New {isCanvasProposal ? 'Canvas' : 'Page'}
                  </span>
                )}
                {isNewFile && isPending ? (
                  <button
                    type="button"
                    onClick={() => setIsModalOpen(true)}
                    className="text-xs font-bold text-slate-900 dark:text-white hover:text-indigo-600 dark:hover:text-indigo-400 hover:underline truncate max-w-[240px]"
                    title="Preview new file before creating"
                  >
                    {proposal.targetTitle}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      navigateToItem(proposal.targetType, proposal.targetId, proposal.projectId)
                    }
                    className="text-xs font-bold text-slate-900 dark:text-white hover:text-indigo-600 dark:hover:text-indigo-400 hover:underline truncate max-w-[240px]"
                  >
                    {proposal.targetTitle}
                  </button>
                )}
                <div className="flex items-center gap-1 font-mono text-[10px] font-bold">
                  {stats.added > 0 && (
                    <span className="px-1.5 py-0.2 rounded bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300">
                      +{stats.added}
                    </span>
                  )}
                  {stats.modified > 0 && (
                    <span className="px-1.5 py-0.2 rounded bg-amber-100 dark:bg-amber-950/70 text-amber-700 dark:text-amber-300">
                      ~{stats.modified}
                    </span>
                  )}
                  {stats.deleted > 0 && (
                    <span className="px-1.5 py-0.2 rounded bg-rose-100 dark:bg-rose-950/70 text-rose-700 dark:text-rose-300">
                      -{stats.deleted}
                    </span>
                  )}
                </div>
              </div>
              <p
                dir={detectTextDirection(proposal.summaryOfChanges)}
                className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-md"
              >
                {proposal.summaryOfChanges}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {isPending ? (
              <>
                <button
                  type="button"
                  onClick={() => setIsModalOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-2xs transition"
                >
                  <GitCompare className="w-3.5 h-3.5" />
                  Review Changes
                </button>
                <button
                  type="button"
                  onClick={handleAcceptAll}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition"
                  title={
                    isNewFile
                      ? `Accept and create this new ${isCanvasProposal ? 'canvas' : 'page'} in your project`
                      : 'Accept all proposed edits and save previous version to history'
                  }
                >
                  <CheckCheck className="w-3.5 h-3.5" />
                  {isNewFile ? 'Accept & Create' : 'Accept'}
                </button>
                <button
                  type="button"
                  onClick={handleReject}
                  className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-500 hover:text-rose-600 hover:border-rose-300 transition"
                  title={isNewFile ? 'Discard new file' : 'Reject changes'}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </>
            ) : (
              <>
                {proposal.status === 'accepted_all' && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300">
                    <CheckCheck className="w-3.5 h-3.5" />{' '}
                    {isNewFile ? 'Created in Project' : 'Accepted · Saved to History'}
                  </span>
                )}
                {proposal.status === 'accepted_partial' && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300">
                    <Check className="w-3.5 h-3.5" />{' '}
                    {isNewFile ? 'Created (Selected Blocks)' : 'Partially Accepted · Saved to History'}
                  </span>
                )}
                {proposal.status === 'rejected' && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-full bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300">
                    <X className="w-3.5 h-3.5" /> Rejected
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setIsModalOpen(true)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:border-indigo-400 transition"
                  title="View diff"
                >
                  <Eye className="w-3 h-3" />
                  View Diff
                </button>
                {proposal.status !== 'rejected' && (
                  <button
                    type="button"
                    onClick={() =>
                      navigateToItem(proposal.targetType, proposal.targetId, proposal.projectId)
                    }
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-medium text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 transition"
                  >
                    Open
                    <ExternalLink className="w-3 h-3" />
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {/* Full-Screen Antigravity-Style Side-by-Side Diff Review Modal */}
      {isModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6"
          onClick={() => setIsModalOpen(false)}
        >
          <div
            className="w-full max-w-6xl max-h-[90vh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="p-2 rounded-xl bg-indigo-600 text-white shrink-0">
                  <GitCompare className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    {isNewFile && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-bold uppercase tracking-wider shrink-0">
                        New {isCanvasProposal ? 'Canvas' : 'Page'}
                      </span>
                    )}
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                      {isNewFile ? 'Preview New File' : 'Review Changes'} — {proposal.targetTitle}
                    </h3>
                    <div className="flex items-center gap-1 font-mono text-[11px] font-bold">
                      {stats.added > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300">
                          +{stats.added} added
                        </span>
                      )}
                      {stats.modified > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300">
                          ~{stats.modified} modified
                        </span>
                      )}
                      {stats.deleted > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300">
                          -{stats.deleted} deleted
                        </span>
                      )}
                    </div>
                  </div>
                  <p
                    dir={detectTextDirection(proposal.summaryOfChanges)}
                    className="text-xs text-slate-500 dark:text-slate-400 mt-0.5"
                  >
                    {proposal.summaryOfChanges}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {!isCanvasProposal && targetPage && isPending && (
                  <button
                    type="button"
                    onClick={() => setShowFullContext((v) => !v)}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition ${
                      showFullContext
                        ? 'bg-indigo-50 dark:bg-indigo-950/60 border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300'
                        : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {showFullContext ? 'Full Page Context' : 'Changed Blocks Only'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 transition"
                  title="Close (Esc)"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Optional Title Change Banner */}
            {proposal.proposedTitle && (
              <div className="px-5 py-2 border-b border-amber-200/70 dark:border-amber-900/60 bg-amber-50/60 dark:bg-amber-950/30 flex flex-wrap items-center gap-2 text-xs">
                <span className="font-bold text-amber-800 dark:text-amber-300 uppercase text-[10px]">
                  Page Title Change:
                </span>
                <span className="line-through text-rose-700 dark:text-rose-300 bg-rose-100/70 dark:bg-rose-950/60 px-1.5 py-0.5 rounded">
                  {proposal.previousTitle || proposal.targetTitle}
                </span>
                <span className="text-slate-400">→</span>
                <span className="font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-100/70 dark:bg-emerald-950/60 px-1.5 py-0.5 rounded">
                  {proposal.proposedTitle}
                </span>
              </div>
            )}

            {/* Split-Pane Column Headers */}
            <div className="grid grid-cols-1 md:grid-cols-2 border-b border-slate-200 dark:border-slate-800 bg-slate-100/80 dark:bg-slate-900 text-[11px] font-bold uppercase tracking-wider">
              <div className="px-4 py-2 text-rose-700 dark:text-rose-300 md:border-r border-slate-200 dark:border-slate-800">
                {isNewFile ? 'Before (New File — Not Created Yet)' : 'Before (Current File)'}
              </div>
              <div className="px-4 py-2 text-emerald-700 dark:text-emerald-300">
                {isNewFile ? 'After (New File Proposed by AI Agent)' : 'After (Proposed by AI Agent)'}
              </div>
            </div>

            {/* Side-by-Side Diff Body: Canvas Visual SVG vs. Page Block Diff */}
            {isCanvasProposal &&
            proposal.beforeCanvasState &&
            proposal.afterCanvasState &&
            canvasDiffViewMeta ? (
              <div className="flex-1 overflow-y-auto p-4 space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] font-semibold text-rose-700 dark:text-rose-300">
                      <span>
                        {isNewFile
                          ? 'Does not exist yet'
                          : `${proposal.beforeCanvasState.nodes.length} nodes · ${proposal.beforeCanvasState.connectors.length} connectors`}
                      </span>
                      {!isNewFile && (
                        <span className="text-[10px] font-normal text-slate-400">
                          Amber = modified · Red dashed = removed
                        </span>
                      )}
                    </div>
                    {isNewFile ? (
                      <div className="w-full h-[340px] rounded-xl border-2 border-dashed border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 flex flex-col items-center justify-center text-center px-6 gap-2">
                        <LayoutGrid className="w-8 h-8 text-slate-300 dark:text-slate-600" />
                        <div className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                          New Canvas Preview
                        </div>
                        <p className="text-[11px] text-slate-400 dark:text-slate-500 max-w-xs">
                          This canvas does not exist in your workspace yet. Inspect the diagram on
                          the right and click <strong>Accept &amp; Create</strong> to add it to your
                          project.
                        </p>
                      </div>
                    ) : (
                      <CanvasSvgPreview
                        nodes={proposal.beforeCanvasState.nodes}
                        connectors={proposal.beforeCanvasState.connectors}
                        viewBox={canvasDiffViewMeta.viewBox}
                        markerId={`arrow-before-${proposal.id}`}
                        highlightByNodeId={canvasDiffViewMeta.beforeHl}
                      />
                    )}
                  </div>
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                      <span>
                        {proposal.afterCanvasState.nodes.length} nodes ·{' '}
                        {proposal.afterCanvasState.connectors.length} connectors
                      </span>
                      <span className="text-[10px] font-normal text-slate-400">
                        {isNewFile ? 'Green = new nodes' : 'Green = added · Amber = modified'}
                      </span>
                    </div>
                    <CanvasSvgPreview
                      nodes={proposal.afterCanvasState.nodes}
                      connectors={proposal.afterCanvasState.connectors}
                      viewBox={canvasDiffViewMeta.viewBox}
                      markerId={`arrow-after-${proposal.id}`}
                      highlightByNodeId={canvasDiffViewMeta.afterHl}
                    />
                  </div>
                </div>

                {/* Itemized Canvas Change Log */}
                {proposal.canvasChangeSummary && proposal.canvasChangeSummary.length > 0 && (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3 space-y-1.5">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                      Proposed Canvas Changes ({proposal.canvasChangeSummary.length})
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {proposal.canvasChangeSummary.map((ch, idx) => (
                        <span
                          key={`${ch.id}-${idx}`}
                          className={`inline-flex items-center px-2 py-0.5 rounded-lg text-[11px] font-medium border ${
                            ch.changeType === 'added'
                              ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                              : ch.changeType === 'deleted'
                              ? 'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
                              : 'bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          {ch.label}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : (
            <div className="flex-1 overflow-y-auto divide-y divide-slate-200/70 dark:divide-slate-800/80">
              {diffRows.map((row) => {
                if (row.kind === 'unchanged') {
                  const dir = detectTextDirection(row.block.content);
                  const typeTag = BLOCK_TYPE_BADGE[row.block.type] || row.block.type.toUpperCase();
                  return (
                    <div
                      key={`unchanged-${row.block.id}`}
                      className="grid grid-cols-1 md:grid-cols-2 text-xs text-slate-500 dark:text-slate-400 bg-slate-50/40 dark:bg-slate-950/20"
                    >
                      <div className="px-4 py-2 md:border-r border-slate-200/70 dark:border-slate-800/80 flex items-start gap-2.5">
                        <span className="font-mono text-[10px] text-slate-400 w-5 shrink-0 pt-0.5 text-right select-none">
                          {row.lineNo}
                        </span>
                        <span className="px-1 py-0.2 rounded bg-slate-200/70 dark:bg-slate-800 text-[9px] font-mono shrink-0 mt-0.5">
                          {typeTag}
                        </span>
                        <div dir={dir} className="whitespace-pre-wrap leading-relaxed flex-1">
                          {row.block.content || <span className="italic opacity-50">(empty)</span>}
                        </div>
                      </div>
                      <div className="px-4 py-2 flex items-start gap-2.5">
                        <span className="font-mono text-[10px] text-slate-400 w-5 shrink-0 pt-0.5 text-right select-none">
                          {row.lineNo}
                        </span>
                        <span className="px-1 py-0.2 rounded bg-slate-200/70 dark:bg-slate-800 text-[9px] font-mono shrink-0 mt-0.5">
                          {typeTag}
                        </span>
                        <div dir={dir} className="whitespace-pre-wrap leading-relaxed flex-1">
                          {row.block.content || <span className="italic opacity-50">(empty)</span>}
                        </div>
                      </div>
                    </div>
                  );
                }

                const { change } = row;
                const checked = !!selectedBlocks[change.blockId];
                const dir = detectTextDirection(change.afterText || change.beforeText);
                const beforeType =
                  BLOCK_TYPE_BADGE[change.beforeBlock?.type || 'paragraph'] || 'PARA';
                const afterType =
                  BLOCK_TYPE_BADGE[change.afterBlock?.type || change.beforeBlock?.type || 'paragraph'] ||
                  'PARA';

                const wordDiff =
                  change.changeType === 'modified'
                    ? computeWordDiff(change.beforeText, change.afterText)
                    : null;

                return (
                  <div
                    key={change.blockId}
                    className={`${!checked && isPending ? 'opacity-50' : ''}`}
                  >
                    {/* Hunk Control Strip */}
                    <div className="px-4 py-1.5 bg-slate-100/70 dark:bg-slate-800/60 flex items-center justify-between gap-2 text-[11px]">
                      <label className="inline-flex items-center gap-2 cursor-pointer select-none font-semibold">
                        <input
                          type="checkbox"
                          disabled={!isPending}
                          checked={checked}
                          onChange={() => toggleBlock(change.blockId)}
                          className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        {change.changeType === 'added' && (
                          <span className="text-emerald-700 dark:text-emerald-300">
                            + Added Block ({afterType})
                          </span>
                        )}
                        {change.changeType === 'modified' && (
                          <span className="text-amber-700 dark:text-amber-300">
                            ~ Modified Block ({beforeType}
                            {afterType !== beforeType ? ` → ${afterType}` : ''})
                          </span>
                        )}
                        {change.changeType === 'deleted' && (
                          <span className="text-rose-700 dark:text-rose-300">
                            - Deleted Block ({beforeType})
                          </span>
                        )}
                      </label>
                      <span className="font-mono text-[10px] text-slate-400">
                        {change.blockId}
                      </span>
                    </div>

                    {/* Split Cells */}
                    <div className="grid grid-cols-1 md:grid-cols-2 text-xs">
                      {/* BEFORE CELL */}
                      <div
                        className={`px-4 py-3 md:border-r border-slate-200 dark:border-slate-800 flex items-start gap-2.5 ${
                          change.changeType === 'added'
                            ? 'bg-slate-100/50 dark:bg-slate-950/40'
                            : 'bg-rose-50/75 dark:bg-rose-950/30'
                        }`}
                      >
                        <span className="font-mono text-[10px] text-rose-500/80 w-5 shrink-0 pt-0.5 text-right select-none">
                          {change.changeType === 'added' ? '' : row.lineNo}
                        </span>
                        <div dir={dir} className="whitespace-pre-wrap leading-relaxed flex-1">
                          {change.changeType === 'added' ? (
                            <span className="italic text-slate-400">(Did not exist before)</span>
                          ) : change.changeType === 'deleted' ? (
                            <span className="bg-rose-200/80 dark:bg-rose-900/70 text-rose-950 dark:text-rose-100 px-1 rounded line-through">
                              {change.beforeText}
                            </span>
                          ) : wordDiff ? (
                            <span className="text-rose-950 dark:text-rose-100">
                              {wordDiff.beforeTokens.map((tok, ti) =>
                                tok.removed ? (
                                  <span
                                    key={ti}
                                    className="bg-rose-300/80 dark:bg-rose-800/80 text-rose-950 dark:text-white rounded px-0.5 line-through"
                                  >
                                    {tok.text}
                                  </span>
                                ) : (
                                  <React.Fragment key={ti}>{tok.text}</React.Fragment>
                                )
                              )}
                            </span>
                          ) : (
                            change.beforeText
                          )}
                        </div>
                      </div>

                      {/* AFTER CELL */}
                      <div
                        className={`px-4 py-3 flex items-start gap-2.5 ${
                          change.changeType === 'deleted'
                            ? 'bg-slate-100/50 dark:bg-slate-950/40'
                            : 'bg-emerald-50/75 dark:bg-emerald-950/30'
                        }`}
                      >
                        <span className="font-mono text-[10px] text-emerald-600/80 w-5 shrink-0 pt-0.5 text-right select-none">
                          {change.changeType === 'deleted' ? '' : row.lineNo}
                        </span>
                        <div dir={dir} className="whitespace-pre-wrap leading-relaxed flex-1">
                          {change.changeType === 'deleted' ? (
                            <span className="italic text-slate-400">(Block removed)</span>
                          ) : change.changeType === 'added' ? (
                            <span className="bg-emerald-200/75 dark:bg-emerald-900/70 text-emerald-950 dark:text-emerald-100 px-1 rounded font-medium">
                              {change.afterText}
                            </span>
                          ) : wordDiff ? (
                            <span className="text-emerald-950 dark:text-emerald-100">
                              {wordDiff.afterTokens.map((tok, ti) =>
                                tok.added ? (
                                  <span
                                    key={ti}
                                    className="bg-emerald-300/80 dark:bg-emerald-800/80 text-emerald-950 dark:text-white rounded px-0.5 font-semibold"
                                  >
                                    {tok.text}
                                  </span>
                                ) : (
                                  <React.Fragment key={ti}>{tok.text}</React.Fragment>
                                )
                              )}
                            </span>
                          ) : (
                            change.afterText
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
            )}

            {/* Modal Footer with Version History Guarantee & Decision Buttons */}
            <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                <History className="w-4 h-4 text-indigo-500 shrink-0" />
                {isNewFile ? (
                  <span>
                    Accepting will create this new {isCanvasProposal ? 'canvas' : 'page'} in your
                    project.
                  </span>
                ) : (
                  <span>
                    Accepting automatically saves a snapshot of the current{' '}
                    {isCanvasProposal ? 'canvas' : 'page'} into{' '}
                    <strong>Version History</strong> before applying changes.
                  </span>
                )}
              </div>

              {isPending ? (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleReject}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white dark:bg-slate-800 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-800 transition"
                  >
                    <X className="w-3.5 h-3.5" />
                    {isNewFile ? 'Discard' : 'Reject'}
                  </button>
                  {!isCanvasProposal && (
                    <button
                      type="button"
                      onClick={handleAcceptSelected}
                      disabled={selectedCount === 0}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm transition disabled:opacity-40"
                    >
                      <Check className="w-3.5 h-3.5" />
                      {isNewFile ? `Create Selected (${selectedCount})` : `Accept Selected (${selectedCount})`}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleAcceptAll}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm transition"
                  >
                    <CheckCheck className="w-3.5 h-3.5" />
                    {isNewFile
                      ? isCanvasProposal
                        ? 'Accept & Create Canvas'
                        : 'Accept & Create Page'
                      : isCanvasProposal
                      ? 'Accept Changes'
                      : 'Accept All'}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-300 dark:hover:bg-slate-700 transition"
                >
                  Close
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
};
