/**
 * Shared store instance, configured once at startup and reused by the
 * REST API, realtime layer and AI modules.
 *
 * The store directory comes from DATA_DIR (default ./data) so the whole
 * graph survives restarts.
 */

import * as path from 'path';
import { GraphStore } from '../store/graphStore';

export function resolveDataDir(): string {
  return process.env.DATA_DIR || path.resolve(process.cwd(), 'data');
}

export const graphStore = new GraphStore(resolveDataDir());
