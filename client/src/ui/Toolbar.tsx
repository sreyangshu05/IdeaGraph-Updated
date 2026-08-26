import React from 'react';
import { Plus, GitBranch, Maximize2, History, Download, Upload, LogOut, FolderPlus, Folder, Trash2 } from 'lucide-react';
import { User } from '../types';
import { useGraphStore } from '../state/store';
import { ConnectionStatus } from '../realtime';
import { StatusPill } from './StatusPill';

interface ToolbarProps {
  user: User | null;
  canEdit: boolean;
  status: ConnectionStatus;
  edgeMode: boolean;
  graphs: string[];
  currentGraphId: string;
  onSwitchGraph: (id: string) => void;
  onCreateGraph: () => void;
  onToggleEdgeMode: () => void;
  onNewNode: () => void;
  onDeleteSelected: () => void;
  onFit: () => void;
  onOpenHistory: () => void;
  onExport: () => void;
  onImport: () => void;
  onLogout: () => void;
}

export function Toolbar(props: ToolbarProps) {
  const search = useGraphStore((s) => s.search);
  const setSearch = useGraphStore((s) => s.setSearch);
  const nodes = useGraphStore((s) => s.nodes);
  const edges = useGraphStore((s) => s.edges);
  const selectedNodeIds = useGraphStore((s) => s.selectedNodeIds);
  const selectedEdgeIds = useGraphStore((s) => s.selectedEdgeIds);

  const allTags = Array.from(new Set(nodes.flatMap((n) => n.tags))).sort();
  const activeTags = useGraphStore((s) => s.activeTags);
  const setActiveTags = useGraphStore((s) => s.setActiveTags);

  function toggleTag(tag: string) {
    setActiveTags(activeTags.includes(tag) ? activeTags.filter((t) => t !== tag) : [...activeTags, tag]);
  }

  return (
    <header className="topbar">
      <div className="group brand">
        <span className="brand-mark" aria-hidden="true">◈</span>
        <span className="brand-name">IdeaGraph</span>
      </div>

      <div className="group toolbar-center">
        <input
          className="search"
          type="search"
          placeholder="Search nodes & tags…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="Search graph"
        />
        {allTags.length > 0 && (
          <div className="tag-cloud">
            {allTags.map((tag) => (
              <button
                key={tag}
                className={'tag-chip' + (activeTags.includes(tag) ? ' active' : '')}
                onClick={() => toggleTag(tag)}
                aria-pressed={activeTags.includes(tag)}
              >
                #{tag}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="group toolbar-actions">
        <div className="graph-switcher" title="Active graph">
          <Folder size={15} aria-hidden="true" className="graph-switcher-icon" />
          <select
            aria-label="Active graph"
            className="graph-select"
            value={props.currentGraphId}
            onChange={(e) => props.onSwitchGraph(e.target.value)}
          >
            {props.graphs.length === 0 && <option value={props.currentGraphId}>{props.currentGraphId}</option>}
            {props.graphs.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
          {props.canEdit && (
            <button
              className="btn btn-ghost icon-only graph-new"
              onClick={props.onCreateGraph}
              title="Create a new graph"
              aria-label="Create a new graph"
            >
              <FolderPlus size={16} aria-hidden="true" />
            </button>
          )}
        </div>

        <StatusPill status={props.status} />
        {!props.canEdit && <span className="read-only-badge">Viewer · read-only</span>}

        {props.canEdit && (
          <>
            <button className="btn" onClick={props.onNewNode} title="Add a node (N)">
              <Plus size={16} aria-hidden="true" /> <span className="btn-text">Node</span>
            </button>
            <button
              className={'btn' + (props.edgeMode ? ' btn-primary' : '')}
              onClick={props.onToggleEdgeMode}
              title="Toggle link mode (E) — drag from a node to connect it"
            >
              <GitBranch size={16} aria-hidden="true" /> <span className="btn-text">Link</span>
            </button>
            {(selectedNodeIds.length > 0 || selectedEdgeIds.length > 0) && (
              <button className="btn btn-danger" onClick={props.onDeleteSelected} title="Delete selected (Delete)">
                <Trash2 size={16} aria-hidden="true" /> <span className="btn-text">Delete</span>
              </button>
            )}
          </>
        )}

        <button className="btn" onClick={props.onFit} title="Fit graph to screen (F)">
          <Maximize2 size={16} aria-hidden="true" /> <span className="btn-text">Fit</span>
        </button>
        <button className="btn" onClick={props.onOpenHistory} title="Version history">
          <History size={16} aria-hidden="true" /> <span className="btn-text">History</span>
        </button>
        <button className="btn" onClick={props.onImport} title="Import CSV">
          <Upload size={16} aria-hidden="true" /> <span className="btn-text">Import</span>
        </button>
        <button className="btn" onClick={props.onExport} title="Export JSON">
          <Download size={16} aria-hidden="true" /> <span className="btn-text">Export</span>
        </button>

        {props.user && (
          <div className="user-menu">
            <span className="user-chip" title={props.user.email}>
              <span className="user-avatar" aria-hidden="true">{props.user.email[0]?.toUpperCase()}</span>
              <span className="user-meta">
                <span className="user-email">{props.user.email}</span>
                <span className="user-role">{props.user.role}</span>
              </span>
            </span>
            <button className="btn btn-ghost icon-only" onClick={props.onLogout} title="Sign out" aria-label="Sign out">
              <LogOut size={16} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
