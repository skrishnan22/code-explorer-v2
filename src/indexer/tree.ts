import type { CodeGraph, GraphEdge, NodeType } from './graph';

export interface IndexMetadata {
  repo_path: string;
  repo_name: string;
  indexed_at: string;
  git_commit: string | null;
  file_count: number;
  entity_count: number;
  index_version: string;

  parse_failures?: {
    count: number;
    sample_paths: string[];
  };
}

export interface ExplorerIndex {
  meta: IndexMetadata;
  nodes: Record<string, ExplorerNode>;
  root_ids: string[];
}

export interface ExplorerNode {
  id: string;
  type: NodeType;
  name: string;
  level: number;

  signature: string | null;
  docstring: string | null;
  summary: string | null;

  children: string[];
  parent: string | null;

  file_path: string | null;
  line_range: [number, number] | null;

  has_summary: boolean;
  is_expandable: boolean;
}

function buildChildrenMap(edges: GraphEdge[], edgeType: 'contains' | 'imports'): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.type !== edgeType) {
      continue;
    }
    const list = map.get(edge.from) ?? [];
    list.push(edge.to);
    map.set(edge.from, list);
  }
  return map;
}

function basenamePosix(p: string): string {
  return p.includes('/') ? p.slice(p.lastIndexOf('/') + 1) : p;
}

function computeLevels(rootIds: string[], childrenMap: Map<string, string[]>): Map<string, number> {
  const levels = new Map<string, number>();
  const queue: Array<{ id: string; level: number }> = [];

  for (const root of rootIds) {
    queue.push({ id: root, level: 1 });
  }

  for (let i = 0; i < queue.length; i += 1) {
    const current = queue[i] as { id: string; level: number };

    const existing = levels.get(current.id);
    if (existing !== undefined && existing <= current.level) {
      continue;
    }

    levels.set(current.id, current.level);
    for (const child of childrenMap.get(current.id) ?? []) {
      queue.push({ id: child, level: current.level + 1 });
    }
  }

  return levels;
}

export function buildExplorerTree(
  graph: CodeGraph,
  meta: IndexMetadata,
): ExplorerIndex {
  const nodes: Record<string, ExplorerNode> = Object.create(null);
  const containsChildren = buildChildrenMap(graph.edges, 'contains');

  const parentById = new Map<string, string>();
  for (const edge of graph.edges) {
    if (edge.type !== 'contains') {
      continue;
    }
    parentById.set(edge.to, edge.from);
  }

  // Roots are nodes with no parent in contains edges.
  // Prefer directories, but include top-level files too.
  const rootCandidates = Object.values(graph.nodes)
    .filter((n) => (n.type === 'directory' || n.type === 'file') && !parentById.has(n.id))
    .map((n) => ({ id: n.id, type: n.type }));

  const root_ids = rootCandidates
    .sort((a, b) => {
      const rank = (t: NodeType): number => (t === 'directory' ? 0 : 1);
      const d = rank(a.type) - rank(b.type);
      return d !== 0 ? d : a.id.localeCompare(b.id);
    })
    .map((r) => r.id);

  const levels = computeLevels(root_ids, containsChildren);

  for (const [id, node] of Object.entries(graph.nodes)) {
    const children = (containsChildren.get(id) ?? []).slice().sort((a, b) => a.localeCompare(b));
    const parent = parentById.get(id) ?? null;

    const level = levels.get(id) ?? 1;

    const file_path = node.type === 'file' || node.type === 'class' || node.type === 'function' || node.type === 'method' ? node.path : null;
    const name = node.type === 'directory' ? basenamePosix(node.path) : node.name;

    nodes[id] = {
      id,
      type: node.type,
      name,
      level,

      signature: node.signature,
      docstring: node.docstring,
      summary: null,

      children,
      parent,

      file_path,
      line_range: node.line_range,

      has_summary: false,
      is_expandable: children.length > 0,
    };
  }

  return { meta, nodes, root_ids };
}
