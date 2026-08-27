import React, { useCallback, useEffect, useRef, useState } from 'react';
import '../styles.css';
import { getUser, replaceStoredUser, subscribeAuth, clearSession, canEdit } from '../auth';
import { connectRealtime, disconnectRealtime, getConnectionStatus, subscribeStatus, sendOperation, requestSync, ConnectionStatus } from '../realtime';
import { useGraphStore } from '../state/store';
import { generateOpId } from '../ops';
import { api } from '../api';
import { User } from '../types';
import { downloadJson } from '../download';
import { LoginView } from './LoginView';
import { Toolbar } from './Toolbar';
import Canvas from './Canvas';
import { Inspector } from './Inspector';

interface Toast {
  id: number;
  type: 'ok' | 'err';
  msg: string;
}

const NODE_W = 150;
const NODE_H = 64;

export default function App() {
  const [user, setUser] = useState<User | null>(() => getUser());
  const [status, setStatus] = useState<ConnectionStatus>(() => getConnectionStatus());
  const [edgeMode, setEdgeMode] = useState(false);
  const [showInspector, setShowInspector] = useState(true);
  const [fitSignal, setFitSignal] = useState(0);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [isMobile, setIsMobile] = useState(() => window.matchMedia('(max-width: 768px)').matches);
  const [graphs, setGraphs] = useState<string[]>([]);
  const toastSeq = useRef(0);

  const nodes = useGraphStore((s) => s.nodes);
  const graphId = useGraphStore((s) => s.graphId) ?? 'default';
  const canWrite = canEdit();

  // Track responsive breakpoint.
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 768px)');
    const fn = () => setIsMobile(mq.matches);
    mq.addEventListener('change', fn);
    return () => mq.removeEventListener('change', fn);
  }, []);

  // Refresh the list of graphs (used after login and after create/switch).
  const refreshGraphs = useCallback(async () => {
    try {
      const res = await api.listGraphs();
      const ids = res.graphs.map((g) => g.id);
      setGraphs(ids.length ? ids : ['default']);
    } catch {
      setGraphs((prev) => (prev.length ? prev : ['default']));
    }
  }, []);

  // Auth + connection lifecycle. Connect to the current graph's room so the
  // server pushes an authoritative snapshot for whichever graph is active.
  useEffect(() => {
    const unAuth = subscribeAuth(() => {
      setUser(getUser());
      if (getUser()) {
        void refreshGraphs();
        connectRealtime({ graphId: useGraphStore.getState().graphId || 'default' });
      } else {
        disconnectRealtime();
        setGraphs([]);
      }
    });
    const unStatus = subscribeStatus((s) => setStatus(s));
    if (getUser()) {
      void api.me()
        .then((res) => {
          replaceStoredUser(res.user);
          setUser(res.user);
          void refreshGraphs();
          connectRealtime({ graphId: useGraphStore.getState().graphId || 'default' });
        })
        .catch((err) => {
          // If the saved session is invalid, stop retrying with the stale token
          // and return the app to the login view.
          clearSession();
          disconnectRealtime();
          setGraphs([]);
          setUser(null);
          if (!(err instanceof Error)) return;
          console.warn('[ideagraph] session bootstrap failed:', err.message);
        });
    }
    return () => {
      unAuth();
      unStatus();
      disconnectRealtime();
    };
  }, [refreshGraphs]);

  // Toast listener.
  useEffect(() => {
    function onToast(e: Event) {
      const { type, msg } = (e as CustomEvent).detail as { type: 'ok' | 'err'; msg: string };
      const id = ++toastSeq.current;
      setToasts((t) => [...t, { id, type, msg }]);
      setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4000);
    }
    window.addEventListener('ideagraph:toast', onToast);
    return () => window.removeEventListener('ideagraph:toast', onToast);
  }, []);

  const toggleEdgeMode = useCallback(() => setEdgeMode((v) => !v), []);

  const deleteSelected = useCallback(() => {
    if (!canEdit()) return;
    const state = useGraphStore.getState();
    const graph = state.graphId || 'default';
    for (const id of state.selectedNodeIds) {
      sendOperation({ opId: generateOpId(), graphId: graph, type: 'delete_node', timestamp: Date.now(), payload: { id } });
    }
    for (const id of state.selectedEdgeIds) {
      sendOperation({ opId: generateOpId(), graphId: graph, type: 'delete_edge', timestamp: Date.now(), payload: { id } });
    }
    useGraphStore.getState().clearSelection();
  }, []);

  const newNode = useCallback(() => {
    const gid = (useGraphStore.getState().graphId as string) || 'default';
    const id = generateOpId();
    // Place near the bottom-right of existing content so the fit reveals it.
    let x = 40, y = 40;
    if (nodes.length) {
      x = Math.max(...nodes.map((n) => n.x)) + NODE_W + 40;
      y = Math.max(...nodes.map((n) => n.y)) - NODE_H * 0;
    }
    sendOperation({
      opId: id,
      graphId: gid,
      type: 'add_node',
      timestamp: Date.now(),
      payload: { id, title: 'New idea', description: '', tags: [], x, y },
    });
    setFitSignal((v) => v + 1);
  }, [nodes]);

  const logout = useCallback(() => {
    disconnectRealtime();
    clearSession();
  }, []);

  const exportJson = useCallback(async () => {
    const gid = useGraphStore.getState().graphId;
    if (!gid) return;
    try {
      const graph = await api.exportGraph(gid);
      downloadJson(`ideagraph-${gid}.json`, graph);
      toast('ok', 'Exported JSON');
    } catch (e) {
      const state = useGraphStore.getState();
      downloadJson(`ideagraph-${gid}.json`, { nodes: state.nodes, edges: state.edges, groups: state.groups });
      toast('ok', 'Exported local graph snapshot');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function toast(type: 'ok' | 'err', msg: string) {
    const id = ++toastSeq.current;
    setToasts((t) => [...t, { id, type, msg }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4000);
  }

  const importCsv = useCallback(() => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.csv,text/csv';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      const text = await file.text();
      const gid = useGraphStore.getState().graphId;
      if (!gid) return;
      try {
        const report = await api.importCsv(gid, text);
        // Pull the authoritative snapshot so imported nodes appear on the
        // canvas immediately (import is a REST-only mutation, not broadcast).
        requestSync();
        toast('ok', `Imported ${report.imported.nodes} nodes, ${report.imported.edges} links`);
      } catch (e) {
        toast('err', e instanceof Error ? e.message : 'Import failed');
      }
    };
    input.click();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Push queued offline ops back to server when we come online.
  useEffect(() => {
    if (status === 'connected' && graphId) {
      // Realtime already replays on graph:load; nothing extra needed here.
    }
  }, [status, graphId]);

  // Switch to another graph: re-join its realtime room (server pushes the
  // authoritative snapshot) and refresh the graph list.
  const switchGraph = useCallback(
    (id: string) => {
      if (id === (useGraphStore.getState().graphId ?? 'default')) return;
      useGraphStore.getState().setGraphId(id);
      connectRealtime({ graphId: id });
      setFitSignal((v) => v + 1);
    },
    [],
  );

  // Create a new graph (editor+) and switch to it.
  const createGraph = useCallback(async () => {
    if (!canEdit()) {
      toast('err', 'Editor or admin role required to create graphs.');
      return;
    }
    const want = window.prompt('New graph id (letters, numbers, . _ : -):', `graph-${Date.now().toString(36)}`);
    if (!want || !want.trim()) return;
    try {
      const res = await api.createGraph(want.trim());
      await refreshGraphs();
      useGraphStore.getState().setGraphId(res.id);
      connectRealtime({ graphId: res.id });
      setFitSignal((v) => v + 1);
      toast('ok', `Created graph ${res.id}`);
    } catch (e) {
      toast('err', e instanceof Error ? e.message : 'Failed to create graph');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toast, refreshGraphs]);

  if (!user) return <LoginView />;

  return (
    <div className="app">
      <Toolbar
        user={user}
        canEdit={canWrite}
        status={status}
        edgeMode={edgeMode}
        graphs={graphs}
        currentGraphId={graphId}
        onSwitchGraph={switchGraph}
        onCreateGraph={createGraph}
        onToggleEdgeMode={toggleEdgeMode}
        onNewNode={newNode}
        onDeleteSelected={deleteSelected}
        onFit={() => setFitSignal((v) => v + 1)}
        onOpenHistory={() => setShowInspector(true)}
        onExport={exportJson}
        onImport={importCsv}
        onLogout={logout}
      />

      <div className="body">
        <main className="main">
          <Canvas
            canEdit={canWrite}
            edgeMode={edgeMode}
            setEdgeMode={setEdgeMode}
            fitSignal={fitSignal}
          />
          {!isMobile && (
            <button
              className="btn ghost fab-add"
              data-new-node
              onClick={newNode}
              title="Add node (N)"
              style={{ display: canWrite ? undefined : 'none' }}
            >
              +
            </button>
          )}
        </main>

        {showInspector && (
          <Inspector onClose={() => setShowInspector(false)} isMobile={isMobile} />
        )}
      </div>

      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={'toast ' + t.type}>
            {t.msg}
          </div>
        ))}
      </div>
    </div>
  );
}
