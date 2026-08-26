import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useGraphStore, isNodeVisible } from '../state/store';
import { generateOpId } from '../ops';
import { sendOperation } from '../realtime';
import { GraphNode } from '../types';

interface Viewport {
  x: number;
  y: number;
  k: number;
}

interface DragState {
  kind: 'pan' | 'node' | 'edge';
  startX: number;
  startY: number;
  origX?: number;
  origY?: number;
  nodeId?: string;
  fromId?: string;
}

interface Props {
  canEdit: boolean;
  edgeMode: boolean;
  setEdgeMode: (v: boolean) => void;
  fitSignal: number; // increment to trigger fit-to-screen
}

const NODE_W = 150;
const NODE_H = 64;

function pointInNode(node: GraphNode, px: number, py: number, vp: Viewport): boolean {
  const cx = vp.x + node.x * vp.k;
  const cy = vp.y + node.y * vp.k;
  const w = NODE_W * vp.k;
  const h = NODE_H * vp.k;
  return Math.abs(px - cx) < w / 2 && Math.abs(py - cy) < h / 2;
}

export default function Canvas({ canEdit, edgeMode, setEdgeMode, fitSignal }: Props) {
  const nodes = useGraphStore((s) => s.nodes);
  const edges = useGraphStore((s) => s.edges);
  const groups = useGraphStore((s) => s.groups);
  const selectedNodeIds = useGraphStore((s) => s.selectedNodeIds);
  const selectedEdgeIds = useGraphStore((s) => s.selectedEdgeIds);
  const selectNode = useGraphStore((s) => s.selectNode);
  const selectEdge = useGraphStore((s) => s.selectEdge);
  const clearSelection = useGraphStore((s) => s.clearSelection);
  const upsertNode = useGraphStore((s) => s.upsertNode);
  const search = useGraphStore((s) => s.search);
  const activeTags = useGraphStore((s) => s.activeTags);

  const svgRef = useRef<SVGSVGElement>(null);
  const [viewport, setViewport] = useState<Viewport>({ x: 30, y: 30, k: 1 });
  const dragRef = useRef<DragState | null>(null);
  const [tempEdge, setTempEdge] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const [edgeModeActive, setEdgeModeActive] = useState(edgeMode);
  const edgeModeRef = useRef(edgeMode);
  edgeModeRef.current = edgeMode;

  const toGraph = useCallback(
    (sx: number, sy: number) => ({ x: (sx - viewport.x) / viewport.k, y: (sy - viewport.y) / viewport.k }),
    [viewport],
  );

  const getEventPos = useCallback((e: { clientX: number; clientY: number }) => {
    const svg = svgRef.current!;
    const rect = svg.getBoundingClientRect();
    return {
      sx: e.clientX - rect.left,
      sy: e.clientY - rect.top,
    };
  }, []);

  // ---- Fit to screen ----
  const fit = useCallback(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    if (nodes.length === 0) {
      setViewport({ x: rect.width / 2, y: rect.height / 2, k: 1 });
      return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of nodes) {
      minX = Math.min(minX, n.x); maxX = Math.max(maxX, n.x);
      minY = Math.min(minY, n.y); maxY = Math.max(maxY, n.y);
    }
    const pad = 60;
    const bw = maxX - minX + NODE_W + pad * 2;
    const bh = maxY - minY + NODE_H + pad * 2;
    const k = Math.min(rect.width / bw, rect.height / bh, 1.5);
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    setViewport({
      x: rect.width / 2 - cx * k,
      y: rect.height / 2 - cy * k,
      k,
    });
  }, [nodes]);

  useEffect(() => {
    if (fitSignal > 0) fit();
  }, [fitSignal, fit]);

  // Fit on first content load.
  const fittedOnce = useRef(false);
  useEffect(() => {
    if (nodes.length > 0 && !fittedOnce.current) {
      fittedOnce.current = true;
      // slight delay so layout is measured
      setTimeout(fit, 30);
    }
  }, [nodes.length, fit]);

  // ---- Pointer handlers ----
  function onPointerDown(e: React.PointerEvent<SVGSVGElement>) {
    const rect = svgRef.current!.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const target = (e.target as Element).closest('[data-node-id]');
    const nodeId = target?.getAttribute('data-node-id') ?? undefined;

    if (nodeId) {
      const node = nodes.find((n) => n.id === nodeId);
      if (!node) return;
      // edge-creation handle → temp edge drag
      const isHandle = (e.target as Element).closest('[data-edge-handle]') != null;
      if (canEdit && (edgeModeRef.current || isHandle)) {
        dragRef.current = { kind: 'edge', startX: sx, startY: sy, fromId: nodeId };
        setEdgeModeActive(true);
        setTempEdge({ x1: node.x, y1: node.y, x2: node.x, y2: node.y });
        (e.target as Element).setPointerCapture?.(e.pointerId);
        return;
      }
      // node drag
      if (canEdit && e.button === 0) {
        dragRef.current = { kind: 'node', startX: sx, startY: sy, origX: node.x, origY: node.y, nodeId };
        (e.target as Element).setPointerCapture?.(e.pointerId);
      }
      const additive = e.shiftKey || e.metaKey || e.ctrlKey;
      selectNode(nodeId, additive ? true : undefined);
      return;
    }

    // edge click select
    const edgeEl = (e.target as Element).closest('[data-edge-id]');
    if (edgeEl) {
      const id = edgeEl.getAttribute('data-edge-id')!;
      selectEdge(id, e.shiftKey || e.metaKey || e.ctrlKey);
      return;
    }

    // background → pan
    if (e.button === 0 || e.button === 1) {
      dragRef.current = { kind: 'pan', startX: sx, startY: sy, origX: viewport.x, origY: viewport.y };
      svgRef.current?.setPointerCapture?.(e.pointerId);
      clearSelection();
    }
  }

  function onPointerMove(e: React.PointerEvent<SVGSVGElement>) {
    const rect = svgRef.current!.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const drag = dragRef.current;
    if (!drag) return;

    if (drag.kind === 'pan') {
      setViewport((v) => ({ ...v, x: (drag.origX ?? 0) + (sx - drag.startX), y: (drag.origY ?? 0) + (sy - drag.startY) }));
    } else if (drag.kind === 'node' && drag.nodeId) {
      const g = toGraph(sx, sy);
      const nx = (drag.origX ?? 0) + (g.x - toGraph(drag.startX, drag.startY).x);
      const ny = (drag.origY ?? 0) + (g.y - toGraph(drag.startX, drag.startY).y);
      upsertNode({ ...nodes.find((n) => n.id === drag.nodeId)!, x: Math.round(nx), y: Math.round(ny), updatedAt: Date.now() });
      throttleNodeMove(drag.nodeId, nx, ny);
    } else if (drag.kind === 'edge' && drag.fromId) {
      const from = nodes.find((n) => n.id === drag.fromId);
      const g = toGraph(sx, sy);
      if (from) setTempEdge({ x1: from.x, y1: from.y, x2: g.x, y2: g.y });
    }
  }

  function onPointerUp(e: React.PointerEvent<SVGSVGElement>) {
    const rect = svgRef.current!.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const drag = dragRef.current;
    if (!drag) return;

    if (drag.kind === 'node' && drag.nodeId) {
      const node = nodes.find((n) => n.id === drag.nodeId);
      if (node) flushNodeMove(drag.nodeId);
      svgRef.current?.releasePointerCapture?.(e.pointerId);
    } else if (drag.kind === 'edge' && drag.fromId) {
      // drop target
      const target = nodes.find((n) => n.id !== drag.fromId && pointInNode(n, sx, sy, viewport));
      setTempEdge(null);
      setEdgeModeActive(false);
      if (target && canEdit) {
        const id = generateOpId();
        sendOperation({
          opId: id,
          graphId: (useGraphStore.getState().graphId as string) || 'default',
          type: 'add_edge',
          timestamp: Date.now(),
          payload: { id, from: drag.fromId, to: target.id, directed: true },
        });
      }
      svgRef.current?.releasePointerCapture?.(e.pointerId);
    } else if (drag.kind === 'pan') {
      svgRef.current?.releasePointerCapture?.(e.pointerId);
    }
    dragRef.current = null;
  }

  function onWheel(e: React.WheelEvent<SVGSVGElement>) {
    e.preventDefault();
    const rect = svgRef.current!.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    // focal point in graph coords
    const gx = (sx - viewport.x) / viewport.k;
    const gy = (sy - viewport.y) / viewport.k;
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    const k = Math.min(3, Math.max(0.2, viewport.k * factor));
    setViewport({ x: sx - gx * k, y: sy - gy * k, k });
  }

  // ---- throttled node-position op sending ----
  const lastSendRef = useRef(0);
  const pendingNodeRef = useRef<{ id: string; x: number; y: number } | null>(null);
  function throttleNodeMove(id: string, x: number, y: number) {
    pendingNodeRef.current = { id, x: Math.round(x), y: Math.round(y) };
    const now = Date.now();
    if (now - lastSendRef.current > 120) {
      flushNodeMove(id);
    }
  }
  function flushNodeMove(id: string) {
    const p = pendingNodeRef.current;
    if (p && p.id === id) {
      lastSendRef.current = Date.now();
      pendingNodeRef.current = null;
      sendOperation({
        opId: generateOpId(),
        graphId: (useGraphStore.getState().graphId as string) || 'default',
        type: 'update_node',
        timestamp: Date.now(),
        payload: { id, updates: { x: p.x, y: p.y } },
      });
    }
  }

  // ---- keyboard ----
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement;
      if (target.matches('input, textarea, [contenteditable]')) return;
      if (e.key === 'Escape') { clearSelection(); setEdgeMode(false); return; }
      if (e.key.toLowerCase() === 'f') { fit(); return; }
      if (e.key.toLowerCase() === 'n') { (document.querySelector('[data-new-node]') as HTMLButtonElement)?.click(); return; }
      if (e.key.toLowerCase() === 'e' && canEdit) { setEdgeMode(!edgeModeRef.current); return; }
      if ((e.key === 'Delete' || e.key === 'Backspace') && canEdit) {
        const s = useGraphStore.getState();
        for (const id of s.selectedNodeIds) {
          sendOperation({
            opId: generateOpId(),
            graphId: (s.graphId as string) || 'default',
            type: 'delete_node',
            timestamp: Date.now(),
            payload: { id },
          });
        }
        for (const id of s.selectedEdgeIds) {
          sendOperation({
            opId: generateOpId(),
            graphId: (s.graphId as string) || 'default',
            type: 'delete_edge',
            timestamp: Date.now(),
            payload: { id },
          });
        }
        clearSelection();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canEdit, clearSelection, fit, setEdgeMode]);

  // ---- derived: visible nodes / edges to draw ----
  const visibleNodes = useMemo(() => nodes.filter((n) => isNodeVisible(n, search, activeTags)), [nodes, search, activeTags]);
  const visibleIds = new Set(visibleNodes.map((n) => n.id));
  const visibleEdges = useMemo(
    () => edges.filter((e) => (e.from && visibleIds.has(e.from)) || (e.to && visibleIds.has(e.to))),
    [edges, visibleIds],
  );

  // Highlight ring for matches
  const hasFilter = (search.trim() || activeTags.length) ? true : false;

  const nodeById = useMemo(() => {
    const m = new Map<string, GraphNode>();
    for (const n of nodes) m.set(n.id, n);
    return m;
  }, [nodes]);

  // Group containers: padded bounding box around each group's visible member
  // nodes. Groups with no in-view members are not drawn.
  const groupRects = useMemo(() => {
    return groups
      .map((g) => {
        const members = g.nodeIds.map((id) => nodeById.get(id)).filter((n): n is GraphNode => !!n);
        if (members.length === 0) return null;
        if (!members.some((n) => visibleIds.has(n.id))) return null; // skip fully-filtered groups
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const m of members) {
          minX = Math.min(minX, m.x - NODE_W / 2); maxX = Math.max(maxX, m.x + NODE_W / 2);
          minY = Math.min(minY, m.y - NODE_H / 2); maxY = Math.max(maxY, m.y + NODE_H / 2);
        }
        const pad = 14;
        return { id: g.id, title: g.title, x: minX - pad, y: minY - pad, w: (maxX - minX) + pad * 2, h: (maxY - minY) + pad * 2 };
      })
      .filter((r): r is NonNullable<typeof r> => !!r);
  }, [groups, nodeById, visibleIds]);

  return (
    <div className="canvas-wrap">
      <svg
        ref={svgRef}
        className="canvas"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={onWheel}
        role="application"
        aria-label="Graph canvas"
        tabIndex={0}
      >
        <defs>
          <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="#64748b" />
          </marker>
          <filter id="shadow" x="-30%" y="-30%" width="160%" height="160%">
            <feDropShadow dx="0" dy="3" stdDeviation="4" floodColor="#000" floodOpacity="0.12" />
          </filter>
        </defs>

        {/* grid in screen space */}
        <defs>
          <pattern id="dotgrid" width="22" height="22" patternUnits="userSpaceOnUse" patternTransform={`translate(${viewport.x % 22}, ${viewport.y % 22}) scale(${viewport.k})`}>
            <circle cx="1" cy="1" r="1" fill="#cbd5e1" />
          </pattern>
        </defs>
        <rect x="0" y="0" width="100%" height="100%" fill="url(#dotgrid)" pointerEvents="none" />

        <g transform={`translate(${viewport.x},${viewport.y}) scale(${viewport.k})`} className="canvas-content">
          {/* groups (behind edges & nodes) */}
          {groupRects.map((gr, i) => (
            <g key={gr.id}>
              <rect
                x={gr.x}
                y={gr.y}
                width={gr.w}
                height={gr.h}
                rx={14}
                className="group-rect"
                pointerEvents="none"
              />
              <text x={gr.x + 10} y={gr.y + 8} className="group-label" pointerEvents="none">
                {gr.title}
              </text>
            </g>
          ))}

          {/* edges */}
          {visibleEdges.map((e) => {
            const from = nodeById.get(e.from);
            const to = nodeById.get(e.to);
            if (!from || !to) return null;
            const sx = from.x, sy = from.y, tx = to.x, ty = to.y;
            const selected = selectedEdgeIds.includes(e.id);
            const isLoop = e.from === e.to;
            let pathD: string;
            if (isLoop) {
              const cx = sx, cy = sy - NODE_H * 0.6;
              pathD = `M ${sx} ${sy - NODE_H / 2} C ${cx + 40} ${cy - 40}, ${cx - 40} ${cy - 40}, ${tx} ${ty - NODE_H / 2}`;
            } else {
              const mx = (sx + tx) / 2, my = (sy + ty) / 2;
              pathD = `M ${sx} ${sy} Q ${mx} ${my} ${tx} ${ty}`;
            }
            return (
              <g key={e.id}>
                <path
                  d={pathD}
                  fill="none"
                  stroke={selected ? '#7c3aed' : '#94a3b8'}
                  strokeWidth={selected ? 3.5 : 2}
                  markerEnd={e.directed && !isLoop ? 'url(#arrow)' : undefined}
                  data-edge-id={e.id}
                  className="edge-path"
                />
                {e.label && (
                  <text
                    x={(sx + tx) / 2}
                    y={(sy + ty) / 2 - 6}
                    className="edge-label"
                    textAnchor="middle"
                  >
                    {e.label}
                  </text>
                )}
              </g>
            );
          })}

          {/* temp edge while creating */}
          {tempEdge && (
            <line x1={tempEdge.x1} y1={tempEdge.y1} x2={tempEdge.x2} y2={tempEdge.y2} className="temp-edge" />
          )}

          {/* nodes */}
          {visibleNodes.map((node) => {
            const selected = selectedNodeIds.includes(node.id);
            const match = hasFilter && isNodeVisible(node, search, activeTags);
            return (
              <g
                key={node.id}
                transform={`translate(${node.x},${node.y})`}
                data-node-id={node.id}
                className={'node-g' + (selected ? ' selected' : '') + (match && hasFilter ? ' match' : '') + (edgeModeActive || edgeMode ? ' edge-source' : '')}
                style={{ cursor: canEdit ? 'grab' : 'pointer' }}
              >
                <foreignObject x={-NODE_W / 2} y={-NODE_H / 2} width={NODE_W} height={NODE_H} pointerEvents="none">
                  <div className="node-card">
                    <div className="node-title">{node.title || 'Untitled'}</div>
                    {node.tags.length > 0 && <div className="node-tags">#{node.tags.join(' #')}</div>}
                  </div>
                </foreignObject>
                {canEdit && (
                  <circle
                    cx={NODE_W / 2 + 4}
                    cy={0}
                    r={6}
                    className="edge-handle"
                    data-edge-handle="true"
                  />
                )}
              </g>
            );
          })}

          {/* empty state */}
          {nodes.length === 0 && (
            <g transform={`translate(0,0)`}>
              <text className="empty-hint" x={0} y={0} textAnchor="middle">
                No nodes yet — press N to add one.
              </text>
            </g>
          )}
        </g>
      </svg>
      <div className="canvas-hud">
        <span className="hud-count">{nodes.length} nodes · {edges.length} links</span>
        <span className="hud-zoom">{Math.round(viewport.k * 100)}%</span>
      </div>
    </div>
  );
}
