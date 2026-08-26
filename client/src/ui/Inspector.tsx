import React, { useEffect, useMemo, useState } from 'react';
import { X, Download, Upload, Trash2, RotateCcw, Camera, FolderPlus, Folder, Sparkles } from 'lucide-react';
import { useGraphStore } from '../state/store';
import { generateOpId } from '../ops';
import { getConnectionStatus, sendOperation, requestSync } from '../realtime';
import { api } from '../api';
import { canEdit } from '../auth';
import { downloadJson, downloadCsv } from '../download';
import { Snapshot, GraphGroup, AccessRequest } from '../types';

type Tab = 'inspect' | 'history' | 'data' | 'groups' | 'ai' | 'access';

export function Inspector({ onClose, isMobile }: { onClose: () => void; isMobile: boolean }) {
  const [tab, setTab] = useState<Tab>('inspect');
  const notify = useStoreNotify();
  const canWrite = canEdit();

  // detail passed via tab state
  return (
    <aside className={'inspector' + (isMobile ? ' sheet' : '')} aria-label="Inspector panel">
      <div className="inspector-head">
        <div className="seg seg-sm" role="tablist" aria-label="Inspector sections">
          {(['inspect', 'history', 'data', 'groups', 'ai', ...(canWrite && canEdit() ? ['access' as Tab] : [])] as Tab[]).map((t) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              className={'seg-btn' + (tab === t ? ' active' : '')}
              onClick={() => setTab(t)}
            >
              {t === 'ai' ? 'AI' : t}
            </button>
          ))}
        </div>
        <button className="btn btn-ghost icon-only" onClick={onClose} aria-label="Close panel">
          <X size={16} />
        </button>
      </div>
      <div className="inspector-body">
        {tab === 'inspect' && <InspectPanel notify={notify} canWrite={canWrite} />}
        {tab === 'history' && <HistoryPanel notify={notify} />}
        {tab === 'data' && <DataPanel notify={notify} />}
        {tab === 'groups' && <GroupsPanel notify={notify} canWrite={canWrite} />}
        {tab === 'ai' && <AIPanel notify={notify} />}
        {tab === 'access' && canWrite && canEdit() && <AccessPanel notify={notify} />}
      </div>
    </aside>
  );
}

type Notify = (type: 'ok' | 'err', msg: string) => void;
function useStoreNotify(): Notify {
  return useMemo<Notify>(() => (type, msg) => window.dispatchEvent(new CustomEvent('ideagraph:toast', { detail: { type, msg } })), []);
}

function InspectPanel({ notify, canWrite }: { notify: Notify; canWrite: boolean }) {
  const nodes = useGraphStore((s) => s.nodes);
  const edges = useGraphStore((s) => s.edges);
  const selectedNodeIds = useGraphStore((s) => s.selectedNodeIds);
  const selectedEdgeIds = useGraphStore((s) => s.selectedEdgeIds);
  const upsertNode = useGraphStore((s) => s.upsertNode);
  const upsertEdge = useGraphStore((s) => s.upsertEdge);
  const removeNode = useGraphStore((s) => s.removeNode);
  const removeEdge = useGraphStore((s) => s.removeEdge);
  const clearSelection = useGraphStore((s) => s.clearSelection);
  const graphId = useGraphStore((s) => s.graphId);

  const node = selectedNodeIds.length === 1 ? nodes.find((n) => n.id === selectedNodeIds[0]) : undefined;
  const edge = selectedEdgeIds.length === 1 ? edges.find((e) => e.id === selectedEdgeIds[0]) : undefined;

  const [draft, setDraft] = useState({ title: '', description: '', tags: '' });
  const [edgeDraft, setEdgeDraft] = useState('');

  useEffect(() => {
    if (node) {
      setDraft({ title: node.title, description: node.description, tags: node.tags.join(', ') });
    }
  }, [node?.id, node?.title, node?.description, node?.tags.length]);

  useEffect(() => {
    if (edge) setEdgeDraft(edge.label ?? '');
  }, [edge?.id, edge?.label]);

  function pushNode(updates: Parameters<typeof api.updateNode>[2]) {
    if (!node || !canWrite) return;
    sendOperation({
      opId: generateOpId(),
      graphId: (graphId as string) || 'default',
      type: 'update_node',
      timestamp: Date.now(),
      payload: { id: node.id, updates },
    });
    // optimistic
    upsertNode({ ...node, ...updates, updatedAt: Date.now() });
  }

  function saveDraft() {
    const tags = draft.tags.split(',').map((t) => t.trim()).filter(Boolean);
    pushNode({ title: draft.title, description: draft.description, tags });
  }

  async function deleteSelected() {
    if (!canWrite) return;
    if (selectedNodeIds.length) {
      for (const id of selectedNodeIds) {
        removeNode(id); // optimistic
        sendOperation({
          opId: generateOpId(),
          graphId: (graphId as string) || 'default',
          type: 'delete_node',
          timestamp: Date.now(),
          payload: { id },
        });
      }
      clearSelection();
      notify('ok', `Deleted ${selectedNodeIds.length} node${selectedNodeIds.length === 1 ? '' : 's'}`);
    } else if (selectedEdgeIds.length) {
      for (const id of selectedEdgeIds) {
        removeEdge(id);
        sendOperation({
          opId: generateOpId(),
          graphId: (graphId as string) || 'default',
          type: 'delete_edge',
          timestamp: Date.now(),
          payload: { id },
        });
      }
      clearSelection();
      notify('ok', `Deleted ${selectedEdgeIds.length} link${selectedEdgeIds.length === 1 ? '' : 's'}`);
    }
  }

  if (selectedNodeIds.length > 1) {
    return (
      <div className="panel">
        <h3>Bulk selection</h3>
        <p className="muted">{selectedNodeIds.length} nodes selected.</p>
        {canWrite && (
          <button className="btn btn-danger" onClick={deleteSelected}>
            <Trash2 size={15} /> Delete all
          </button>
        )}
      </div>
    );
  }

  if (node) {
    return (
      <div className="panel">
        <h3>Node</h3>
        <label className="field">
          <span>Title</span>
          <input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} disabled={!canWrite} />
        </label>
        <label className="field">
          <span>Description</span>
          <textarea
            rows={4}
            value={draft.description}
            onChange={(e) => setDraft({ ...draft, description: e.target.value })}
            disabled={!canWrite}
          />
        </label>
        <label className="field">
          <span>Tags (comma separated)</span>
          <input value={draft.tags} onChange={(e) => setDraft({ ...draft, tags: e.target.value })} disabled={!canWrite} placeholder="idea, backlog, ui" />
        </label>
        {canWrite && (
          <button className="btn btn-primary" onClick={saveDraft} style={{ width: '100%' }}>
            Save
          </button>
        )}
        {canWrite && (
          <button className="btn btn-danger" onClick={deleteSelected} style={{ width: '100%', marginTop: 8 }}>
            <Trash2 size={15} /> Delete node
          </button>
        )}
        {!canWrite && <p className="muted">Viewer — read only.</p>}
      </div>
    );
  }

  if (edge) {
    const from = nodes.find((n) => n.id === edge.from);
    const to = nodes.find((n) => n.id === edge.to);
    return (
      <div className="panel">
        <h3>Link</h3>
        <p className="muted">
          {from?.title ?? edge.from} → {to?.title ?? edge.to} {edge.directed && '· directed'}
        </p>
        <label className="field">
          <span>Label</span>
          <input
            value={edgeDraft}
            onChange={(e) => setEdgeDraft(e.target.value)}
            onBlur={() => {
              if (!canWrite || !edge) return;
              const label = edgeDraft.trim();
              // Optimistic local update so the canvas label reflects the edit
              // immediately; the server broadcast reconciles peers.
              upsertEdge({ ...edge, ...(label ? { label } : { label: undefined }) });
              sendOperation({
                opId: generateOpId(),
                graphId: (graphId as string) || 'default',
                type: 'update_edge',
                timestamp: Date.now(),
                payload: { id: edge.id, updates: { label } },
              });
            }}
            disabled={!canWrite}
          />
        </label>
        {canWrite && (
          <button className="btn btn-danger" onClick={deleteSelected} style={{ width: '100%' }}>
            <Trash2 size={15} /> Delete link
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="panel">
      <h3>Graph</h3>
      <p className="muted">
        {nodes.length} nodes · {edges.length} links.
      </p>
      {!canWrite && <p className="hint">Viewer access is read-only. An admin must grant editor access to enable graph changes.</p>}
      {!canWrite && <RequestAccess notify={notify} />}
      <p className="hint">
        Select a node or link to edit it. Press <b>N</b> to add, <b>E</b> to link,
        <b> F</b> to fit, <b>Del</b> to delete.
      </p>
    </div>
  );
}

function RequestAccess({ notify }: { notify: Notify }) {
  const [busy, setBusy] = useState(false);
  async function request(role: 'editor' | 'admin') {
    setBusy(true);
    try {
      await api.requestAccess(role);
      notify('ok', 'Access request sent to the admin');
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'Access request failed');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="access-request">
      <button className="btn btn-primary" onClick={() => request('editor')} disabled={busy}>
        Request edit access
      </button>
      <button className="btn btn-ghost" onClick={() => request('admin')} disabled={busy}>
        Request admin access
      </button>
    </div>
  );
}

function AccessPanel({ notify }: { notify: Notify }) {
  const [requests, setRequests] = useState<AccessRequest[]>([]);
  async function refresh() {
    try {
      setRequests((await api.accessRequests()).requests.filter((request) => request.status === 'pending'));
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'Failed to load access requests');
    }
  }
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 10000);
    return () => window.clearInterval(timer);
  }, []);
  async function resolve(id: string, status: 'approved' | 'rejected') {
    try {
      await api.resolveAccessRequest(id, status);
      setRequests((current) => current.filter((request) => request.id !== id));
      notify('ok', status === 'approved' ? 'Access approved' : 'Access request rejected');
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'Failed to resolve request');
    }
  }
  return (
    <div className="panel">
      <h3>Access requests</h3>
      {!requests.length && <p className="muted">No pending requests.</p>}
      {requests.map((request) => (
        <div className="access-item" key={request.id}>
          <div><b>{request.user?.email ?? 'Unknown user'}</b><span className="muted"> requests {request.requestedRole}</span></div>
          <div className="group-actions">
            <button className="btn btn-primary btn-sm" onClick={() => void resolve(request.id, 'approved')}>Approve</button>
            <button className="btn btn-danger btn-sm" onClick={() => void resolve(request.id, 'rejected')}>Reject</button>
          </div>
        </div>
      ))}
    </div>
  );
}

function HistoryPanel({ notify }: { notify: Notify }) {
  const graphId = useGraphStore((s) => s.graphId);
  const [snapshots, setSnapshots] = useState<Snapshot[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canWrite = canEdit();

  async function refresh() {
    if (!graphId) return;
    setError(null);
    try {
      const res = await api.history(graphId);
      setSnapshots(res.snapshots);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load history');
    }
  }

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graphId]);

  async function snapshot() {
    if (!graphId) return;
    try {
      await api.createSnapshot(graphId, 'manual');
      notify('ok', 'Snapshot created');
      refresh();
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'Failed');
    }
  }

  async function restore(id: string) {
    if (!graphId || !canWrite) return;
    try {
      await api.restoreSnapshot(graphId, id);
      // Restore is a REST-only mutation — the server does not broadcast it.
      // Re-sync the authoritative snapshot so this canvas and the graph room
      // reflect the restored state.
      requestSync();
      notify('ok', 'Restored snapshot');
      refresh();
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'Failed');
    }
  }

  return (
    <div className="panel">
      <div className="row-between">
        <h3>Version history</h3>
        {canWrite && (
          <button className="btn" onClick={snapshot}>
            <Camera size={14} /> Snapshot
          </button>
        )}
      </div>
      {error && <p className="err-text">{error}</p>}
      {snapshots === null ? (
        <p className="muted">Loading…</p>
      ) : snapshots.length === 0 ? (
        <p className="muted">No snapshots yet.</p>
      ) : (
        <ul className="timeline">
          {snapshots.map((s) => (
            <li key={s.id}>
              <div className="tl-meta">
                <span className="tl-time">{new Date(s.createdAt).toLocaleString()}</span>
                {s.reason && <span className="tl-reason">{s.reason}</span>}
              </div>
              {canWrite && (
                <button className="btn btn-ghost btn-sm" onClick={() => restore(s.id)} title="Restore this snapshot">
                  <RotateCcw size={13} /> Restore
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function DataPanel({ notify }: { notify: Notify }) {
  const graphId = useGraphStore((s) => s.graphId);
  const canWrite = canEdit();

  async function exportJson() {
    if (!graphId) return;
    try {
      const graph = await api.exportGraph(graphId);
      downloadJson(`ideagraph-${graphId}.json`, graph);
      notify('ok', 'Exported JSON');
    } catch (e) {
      const state = useGraphStore.getState();
      downloadJson(`ideagraph-${graphId}.json`, { nodes: state.nodes, edges: state.edges, groups: state.groups });
      notify('ok', 'Exported local graph snapshot');
    }
  }

  async function exportCsv() {
    if (!graphId) return;
    try {
      const csv = await api.exportCsv(graphId);
      downloadCsv(`ideagraph-${graphId}.csv`, csv);
      notify('ok', 'Exported CSV');
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'Failed to export');
    }
  }

  function onImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      if (!graphId || typeof reader.result !== 'string') return;
      try {
        const report = await api.importCsv(graphId, reader.result);
        // Import is a REST-only mutation (no realtime broadcast), so pull the
        // authoritative snapshot back so the newly imported nodes/edges appear
        // on the canvas immediately rather than after a manual reload.
        requestSync();
        notify('ok', `Imported ${report.imported.nodes} nodes, ${report.imported.edges} links`);
      } catch (err) {
        notify('err', err instanceof Error ? err.message : 'Failed to import');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  return (
    <div className="panel">
      <h3>Import / Export</h3>
      <p className="muted">Move your graph in and out of IdeaGraph.</p>
      <button className="btn" onClick={exportJson} style={{ width: '100%', marginTop: 8 }}>
        <Download size={15} /> Export JSON
      </button>
      <button className="btn" onClick={exportCsv} style={{ width: '100%', marginTop: 8 }}>
        <Download size={15} /> Export CSV
      </button>
      {canWrite && (
        <label className="btn file-drop" style={{ width: '100%', marginTop: 8 }}>
          <Upload size={15} /> Import CSV
          <input type="file" accept=".csv,text/csv" onChange={onImportFile} hidden />
        </label>
      )}
      <p className="hint">
        CSV columns: kind,title,description,tags,from,to,label,directed.
        Rows: "node,Title,Desc,"tag1|tag2"" or "edge,,,,"From","To",label,true"".
      </p>
    </div>
  );
}

function GroupsPanel({ notify, canWrite }: { notify: Notify; canWrite: boolean }) {
  const groups = useGraphStore((s) => s.groups);
  const nodes = useGraphStore((s) => s.nodes);
  const graphId = useGraphStore((s) => s.graphId);
  const selectedNodeIds = useGraphStore((s) => s.selectedNodeIds);
  const upsertGroup = useGraphStore((s) => s.upsertGroup);
  const removeGroup = useGraphStore((s) => s.removeGroup);
  const [name, setName] = useState('');
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  const gid = (graphId as string) || 'default';

  function nodeTitle(id: string): string {
    return nodes.find((n) => n.id === id)?.title ?? id;
  }

  /** Optimistic membership toggle (add/remove selected nodes to/from a group). */
  async function toggleMembership(group: GraphGroup, nodeIds: string[]) {
    if (!canWrite || nodeIds.length === 0) return;
    // Merge selected ids into membership (dedupe, ensure valid nodes).
    const current = new Set(group.nodeIds);
    for (const id of nodeIds) current.add(id);
    const next = Array.from(current).filter((id) => nodes.some((n) => n.id === id));
    upsertGroup({ ...group, nodeIds: next, updatedAt: Date.now() }); // optimistic
    try {
      await api.updateGroup(gid, group.id, { nodeIds: next });
    } catch (e) {
      upsertGroup(group); // rollback
      notify('err', e instanceof Error ? e.message : 'Failed to update group');
    }
  }

  async function removeFromGroup(group: GraphGroup, nodeId: string) {
    if (!canWrite) return;
    const next = group.nodeIds.filter((id) => id !== nodeId);
    upsertGroup({ ...group, nodeIds: next, updatedAt: Date.now() });
    try {
      await api.updateGroup(gid, group.id, { nodeIds: next });
    } catch (e) {
      upsertGroup(group);
      notify('err', e instanceof Error ? e.message : 'Failed to update group');
    }
  }

  async function createGroup() {
    if (!canWrite) return;
    const title = name.trim();
    if (!title) return;
    try {
      const res = await api.createGroup(gid, title, selectedNodeIds);
      upsertGroup(res.group);
      setName('');
      notify('ok', `Created group "${title}"`);
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'Failed to create group');
    }
  }

  async function renameGroup(group: GraphGroup) {
    if (!canWrite) return;
    const title = (drafts[group.id] ?? group.title).trim();
    if (!title || title === group.title) return;
    const prev = group;
    upsertGroup({ ...group, title, updatedAt: Date.now() });
    try {
      const res = await api.updateGroup(gid, group.id, { title });
      upsertGroup(res.group);
    } catch (e) {
      upsertGroup(prev);
      notify('err', e instanceof Error ? e.message : 'Failed to rename group');
    }
  }

  async function deleteGroup(group: GraphGroup) {
    if (!canWrite) return;
    removeGroup(group.id); // optimistic
    try {
      await api.deleteGroup(gid, group.id);
      notify('ok', 'Deleted group');
    } catch (e) {
      upsertGroup(group); // rollback
      notify('err', e instanceof Error ? e.message : 'Failed to delete group');
    }
  }

  return (
    <div className="panel">
      <div className="row-between">
        <h3>Groups</h3>
        <span className="muted">{groups.length} group{groups.length === 1 ? '' : 's'}</span>
      </div>
      <p className="hint">
        Groups visually cluster nodes on the canvas. Create a group, then add
        selected nodes to it.
      </p>

      {canWrite && (
        <div className="group-create">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="New group name…"
            aria-label="New group name"
            onKeyDown={(e) => e.key === 'Enter' && createGroup()}
          />
          <button className="btn btn-primary" onClick={createGroup} disabled={!name.trim()}>
            <FolderPlus size={15} /> {selectedNodeIds.length ? `Create with ${selectedNodeIds.length} node${selectedNodeIds.length === 1 ? '' : 's'}` : 'Create'}
          </button>
        </div>
      )}

      {groups.length === 0 ? (
        <p className="muted">No groups yet.</p>
      ) : (
        <ul className="group-list">
          {groups.map((g) => (
            <li key={g.id} className="group-item">
              <div className="group-item-head">
                <Folder size={15} className="muted" />
                {canWrite ? (
                  <input
                    className="group-title-input"
                    defaultValue={g.title}
                    value={drafts[g.id] ?? g.title}
                    onChange={(e) => setDrafts((d) => ({ ...d, [g.id]: e.target.value }))}
                    onBlur={() => renameGroup(g)}
                    onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                  />
                ) : (
                  <span className="group-item-title">{g.title}</span>
                )}
                <span className="muted group-count">{g.nodeIds.length}</span>
              </div>
              {canWrite && (
                <div className="group-actions">
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => toggleMembership(g, selectedNodeIds)}
                    disabled={selectedNodeIds.length === 0}
                    title={`Add ${selectedNodeIds.length} selected node${selectedNodeIds.length === 1 ? '' : 's'}`}
                  >
                    + selected ({selectedNodeIds.length})
                  </button>
                  <button className="btn btn-ghost btn-sm btn-danger" onClick={() => deleteGroup(g)}>
                    <Trash2 size={13} /> Delete
                  </button>
                </div>
              )}
              {g.nodeIds.length > 0 && (
                <ul className="group-members">
                  {g.nodeIds.map((id) => (
                    <li key={id} className="group-member">
                      <span>{nodeTitle(id)}</span>
                      {canWrite && (
                        <button className="btn btn-ghost btn-sm" onClick={() => removeFromGroup(g, id)} title="Remove from group">
                          ×
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * AI panel — surfaces the real LLM engine in the UI.
 *
 * When a provider key is configured (`/ai/status` returns realAI:true) these
 * buttons call a real model (semantic suggestions, auto-tagging, summarization,
 * duplicate detection, relationship suggestions). With no key they fall back to
 * the local deterministic engine, and the header clearly says so — we never
 * present the offline engine as "AI".
 */
function AIPanel({ notify }: { notify: Notify }) {
  const nodes = useGraphStore((s) => s.nodes);
  const edges = useGraphStore((s) => s.edges);
  const graphId = useGraphStore((s) => s.graphId);
  const selectedNodeIds = useGraphStore((s) => s.selectedNodeIds);
  const upsertEdge = useGraphStore((s) => s.upsertEdge);
  const gid = (graphId as string) || 'default';
  const canWrite = canEdit();

  const [realAI, setRealAI] = useState<boolean | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<{ node: { id: string; title: string }; reason: string; score: number }[] | null>(null);
  const [summary, setSummary] = useState<{ text: string; provider: string } | null>(null);
  const [tags, setTags] = useState<string[] | null>(null);
  const [dupes, setDupes] = useState<{ nodeIds: string[]; reason: string }[] | null>(null);
  const [rels, setRels] = useState<{ from: string; to: string; label: string; reason: string; score: number; direction: string }[] | null>(null);
  const [relsEmpty, setRelsEmpty] = useState<string | null>(null);
  const [relsSource, setRelsSource] = useState<'ai' | 'local' | null>(null);

  const selectedNode = selectedNodeIds.length === 1 ? nodes.find((n) => n.id === selectedNodeIds[0]) : undefined;

  const busyBtn = (key: string) => busy === key;

  useEffect(() => {
    api.aiStatus().then((s) => setRealAI(s.realAI)).catch(() => setRealAI(false));
  }, []);

  async function run<T>(key: string, fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(key);
    try {
      return await fn();
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'AI request failed');
      return undefined;
    } finally {
      setBusy(null);
    }
  }

  async function suggestRelated() {
    if (!selectedNode) return;
    const res = await run('suggest', () =>
      api.suggest(gid, { nodeId: selectedNode.id, title: selectedNode.title, description: selectedNode.description, tags: selectedNode.tags }, 5),
    );
    if (res) setSuggestions(res.suggestions.map((s) => ({ node: { id: s.node.id, title: s.node.title }, reason: s.reason, score: s.score })));
  }

  async function autoTag() {
    if (!selectedNode) return;
    const res = await run('tag', () => api.autoTag({ title: selectedNode.title, description: selectedNode.description, tags: selectedNode.tags }));
    if (res) setTags(res.tags);
  }

  async function doSummarize() {
    const res = await run('sum', () => api.summarize(gid, selectedNode?.id));
    if (res) setSummary({ text: res.summary, provider: res.provider });
  }

  async function doDupes() {
    const res = await run('dupes', () => api.duplicates(gid));
    if (res) setDupes(res.clusters);
  }

  async function doRels() {
    setRelsEmpty(null);
    setRelsSource(null);
    const res = await run('rels', () => api.relationships(gid, 5));
    if (res) {
      setRels(res.suggestions);
      setRelsSource(res.realAI ? 'ai' : 'local');
      if (!res.suggestions.length) {
        setRelsEmpty(
          realAI === true
            ? 'The model did not return any link candidates for this graph.'
            : 'No obvious links were found. Try adding tags or more descriptive node titles.',
        );
      }
    }
  }

  function nodeTitle(id: string): string {
    return nodes.find((n) => n.id === id)?.title ?? id;
  }

  async function addSuggestedEdge(e: { from: string; to: string; label: string }) {
    if (!canWrite) return;
    const edgeId = generateOpId();
    const edge = {
      id: edgeId,
      graphId: gid,
      from: e.from,
      to: e.to,
      label: e.label,
      directed: true,
      createdAt: Date.now(),
    };

    if (getConnectionStatus() === 'connected') {
      sendOperation({
        opId: generateOpId(),
        graphId: gid,
        type: 'add_edge',
        timestamp: Date.now(),
        payload: { id: edgeId, from: e.from, to: e.to, label: e.label, directed: true },
      });
    } else {
      upsertEdge(edge);
      try {
        await api.createEdge(gid, { from: e.from, to: e.to, label: e.label, directed: true });
        requestSync();
      } catch (err) {
        useGraphStore.getState().removeEdge(edgeId);
        notify('err', err instanceof Error ? err.message : 'Failed to add suggested link');
        return;
      }
    }
    notify('ok', 'Added suggested link');
  }

  return (
    <div className="panel">
      <div className="row-between">
        <h3 className="row-gap"><Sparkles size={15} /> AI assistant</h3>
        <span className={'ai-badge ' + (realAI === true ? 'on' : 'off')}>
          {realAI === true ? 'REAL AI' : realAI === false ? 'LOCAL ENGINE' : '…'}
        </span>
      </div>
      <p className="hint">
        {realAI === true
          ? 'A real LLM is powering these actions.'
          : realAI === false
            ? 'No API key configured — showing offline (deterministic) results. Set AI_API_KEY to enable real LLM reasoning.'
            : 'Checking AI status…'}
      </p>

      {selectedNode ? (
        <>
          <div className="ai-actions">
            <button className="btn" onClick={suggestRelated} disabled={busyBtn('suggest')}>
              <Sparkles size={14} /> {busyBtn('suggest') ? 'Thinking…' : 'Suggest related'}
            </button>
            <button className="btn" onClick={autoTag} disabled={busyBtn('tag')}>
              <Sparkles size={14} /> {busyBtn('tag') ? 'Tagging…' : 'Auto-tag node'}
            </button>
          </div>
          <p className="muted">For: <b>{selectedNode.title || 'Untitled'}</b></p>
        </>
      ) : (
        <p className="muted">Select a single node to get AI suggestions or auto-tag it.</p>
      )}

      <div className="ai-actions">
        <button className="btn" onClick={doSummarize} disabled={busyBtn('sum')}>
          <Sparkles size={14} /> {busyBtn('sum') ? 'Summarizing…' : 'Summarize graph'}
        </button>
        <button className="btn" onClick={doDupes} disabled={busyBtn('dupes')}>
          <Sparkles size={14} /> {busyBtn('dupes') ? 'Scanning…' : 'Find duplicates'}
        </button>
        <button className="btn" onClick={doRels} disabled={busyBtn('rels')}>
          <Sparkles size={14} /> {busyBtn('rels') ? 'Suggesting…' : 'Suggest links'}
        </button>
      </div>

      {tags && tags.length > 0 && (
        <div className="ai-block">
          <h4>Suggested tags</h4>
          <div className="tag-cloud">
            {tags.map((t) => (
              <span key={t} className="tag-chip active" onClick={() => navigator.clipboard?.writeText(t)} title="Copy tag">#{t}</span>
            ))}
          </div>
        </div>
      )}

      {suggestions && suggestions.length > 0 && (
        <div className="ai-block">
          <h4>Related ideas</h4>
          <ul className="ai-list">
            {suggestions.map((s) => (
              <li key={s.node.id}>
                <b>{s.node.title}</b>
                <span className="muted">{s.reason} · {Math.round(s.score * 100)}%</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {summary && (
        <div className="ai-block">
          <h4>{selectedNode ? 'Node summary' : 'Graph summary'}</h4>
          <p>{summary.text}</p>
          <span className="muted">via {summary.provider === 'ai' ? 'real LLM' : 'local engine'}</span>
        </div>
      )}

      {dupes && dupes.length > 0 && (
        <div className="ai-block">
          <h4>Likely duplicates</h4>
          <ul className="ai-list">
            {dupes.map((c) => (
              <li key={c.nodeIds.join('|')}>
                <b>{c.nodeIds.map(nodeTitle).join(' ~ ')}</b>
                <span className="muted">{c.reason}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {rels && rels.length > 0 && (
        <div className="ai-block">
          <h4>Suggested links</h4>
          <ul className="ai-list">
            {rels.map((r) => (
              <li key={`${r.from}-${r.to}`}>
                <b>{nodeTitle(r.from)} → {nodeTitle(r.to)}</b>
                <span className="muted">{r.label} · {r.reason}</span>
                {canWrite && (
                  <button className="btn btn-ghost btn-sm" onClick={() => addSuggestedEdge(r)}>+ Add</button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {rels && rels.length === 0 && relsEmpty && (
        <div className="ai-block">
          <h4>Suggested links</h4>
          <p className="muted">{relsEmpty}</p>
        </div>
      )}

      {rels && rels.length > 0 && relsSource && (
        <p className="muted">
          Suggestions from {relsSource === 'ai' ? 'real LLM' : 'local fallback'}.
        </p>
      )}
    </div>
  );
}
