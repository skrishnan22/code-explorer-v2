import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import { discoverFiles } from './discovery';
import { buildGraph } from './graph';
import { parseFile } from './parser';
import type { ParsedFile } from './model';
import type { CodemapIndex } from './storage';
import { getRepoState } from './storage';
import { buildExplorerTree, type ExplorerIndex, type IndexMetadata } from './tree';

export interface IndexOptions {
  depth?: number | null;
}

const INDEX_VERSION = '0.1';

function repoNameFromPath(repoPath: string): string {
  const base = path.basename(path.resolve(repoPath));
  return base.length > 0 ? base : 'repo';
}

function applyDepthLimit(index: ExplorerIndex, maxDepth: number): ExplorerIndex {
  if (!Number.isFinite(maxDepth) || maxDepth <= 0) {
    return index;
  }

  const keep = new Set<string>();
  for (const node of Object.values(index.nodes)) {
    if (node.level <= maxDepth) {
      keep.add(node.id);
    }
  }

  const nodes: Record<string, ExplorerIndex['nodes'][string]> = Object.create(null);
  for (const [id, node] of Object.entries(index.nodes)) {
    if (!keep.has(id)) {
      continue;
    }
    const children = node.children.filter((childId) => keep.has(childId));
    nodes[id] = {
      ...node,
      children,
      is_expandable: children.length > 0,
    };
  }

  const root_ids = index.root_ids.filter((id) => keep.has(id));
  return { ...index, nodes, root_ids };
}

async function assertDirectory(repoPath: string): Promise<void> {
  const stat = await fs.stat(repoPath);
  if (!stat.isDirectory()) {
    throw new Error(`Not a directory: ${repoPath}`);
  }
}

async function mapWithConcurrency<T, U>(items: T[], concurrency: number, fn: (item: T) => Promise<U>): Promise<U[]> {
  if (items.length === 0) {
    return [];
  }

  const max = Math.max(1, Math.min(concurrency, items.length));
  const results: U[] = new Array(items.length);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    for (;;) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) {
        return;
      }
      results[index] = await fn(items[index] as T);
    }
  }

  await Promise.all(Array.from({ length: max }, () => worker()));
  return results;
}

export async function buildIndex(repoPath: string, options: IndexOptions = {}): Promise<CodemapIndex> {
  const repoRoot = path.resolve(repoPath);
  await assertDirectory(repoRoot);

  const discovered = await discoverFiles(repoRoot);

  const concurrency = Math.max(1, Math.min(os.cpus().length, 8));
  const parseFailures: string[] = [];
  const parsed = await mapWithConcurrency(discovered, concurrency, async (file) => {
    try {
      return await parseFile(file);
    } catch {
      parseFailures.push(file.path);
      const fallback: ParsedFile = {
        path: file.path,
        language: file.language,
        entities: [],
        imports: [],
        exports: [],
      };
      return fallback;
    }
  });

  const graph = buildGraph(parsed);
  const repoState = await getRepoState(repoRoot);

  const parseFailuresSorted = parseFailures.slice().sort((a, b) => a.localeCompare(b));
  const meta: IndexMetadata = {
    repo_path: repoRoot,
    repo_name: repoNameFromPath(repoRoot),
    indexed_at: new Date().toISOString(),
    git_commit: repoState.git_commit,
    file_count: discovered.length,
    entity_count: parsed.reduce((sum, f) => sum + f.entities.length, 0),
    index_version: INDEX_VERSION,
    parse_failures:
      parseFailuresSorted.length > 0
        ? { count: parseFailuresSorted.length, sample_paths: parseFailuresSorted.slice(0, 50) }
        : undefined,
  };

  let inventory = buildExplorerTree(graph, meta);
  if (options.depth && options.depth > 0) {
    inventory = applyDepthLimit(inventory, options.depth);
  }

  return {
    meta,
    inventory,
    graph,
  };
}
