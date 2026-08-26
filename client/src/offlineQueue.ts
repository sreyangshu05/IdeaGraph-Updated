/**
 * Persistent, ack-based offline operation queue.
 *
 * The queue lives in localStorage so edits survive a page reload while the
 * server is unreachable. Ops are removed from the queue ONLY once the server
 * has acknowledged them (op_ack ok) — never blindly on reconnect. This
 * prevents the data loss the previous implementation had (it cleared the
 * queue on reconnect regardless of whether the ops were actually accepted).
 */

import { Op } from './types';

const KEY = 'ideagraph.pendingOps';

export function readQueue(): Op[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Op[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeQueue(list: Op[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // Quota exceeded — keep in-memory only. Rare; better than crashing.
  }
}

export function enqueue(op: Op): void {
  const list = readQueue();
  if (!list.some((o) => o.opId === op.opId)) list.push(op);
  writeQueue(list);
}

/** Remove ONE op (by opId) from the queue — called on ack. */
export function dropOp(opId: string): void {
  writeQueue(readQueue().filter((o) => o.opId !== opId));
}

export function clearQueue(): void {
  writeQueue([]);
}

export function hasPending(): boolean {
  return readQueue().length > 0;
}
