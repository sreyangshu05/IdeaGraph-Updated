import React from 'react';
import { ConnectionStatus } from '../realtime';

const LABEL: Record<ConnectionStatus, string> = {
  connecting: 'Connecting…',
  connected: 'Live',
  reconnecting: 'Reconnecting…',
  offline: 'Offline — queued',
  unauthorized: 'Session error',
};

export function StatusPill({ status }: { status: ConnectionStatus }) {
  const label = LABEL[status] ?? 'Offline';
  return (
    <span className={`status-pill ${status}`} title={label} role="status">
      <span className="dot" aria-hidden="true" />
      <span className="status-label">{label}</span>
    </span>
  );
}
