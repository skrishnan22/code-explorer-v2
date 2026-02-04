import path from 'node:path';

import type { Entity } from './model';
import type { ParsedFile } from './model';

export type NodeType = 'directory' | 'file' | 'class' | 'function' | 'method' | 'type';
export type EdgeType = 'contains' | 'imports' | 'calls' | 'extends' | 'implements';

export interface GraphNode {
  id: string;
  type: NodeType;
  name: string;
  path: string;
  signature: string | null;
  docstring: string | null;
  line_range: [number, number] | null;
}

export interface GraphEdge {
  from: string;
  to: string;
  type: EdgeType;
}

export interface CodeGraph {
  nodes: Record<string, GraphNode>;
  edges: GraphEdge[];
}

function basenamePosix(p: string): string {
  return p.includes('/') ? p.slice(p.lastIndexOf('/') + 1) : p;
}

function dirnamePosix(p: string): string {
  const idx = p.lastIndexOf('/');
  if (idx === -1) {
    return '.';
  }
  return idx === 0 ? '/' : p.slice(0, idx);
}

function normalizePosix(p: string): string {
  return path.posix.normalize(p);
}

function isRelativeImport(specifier: string): boolean {
  return specifier.startsWith('./') || specifier.startsWith('../');
}

function resolveRelativeImport(fromFilePath: string, specifier: string, knownFiles: Set<string>): string | null {
  if (!isRelativeImport(specifier)) {
    return null;
  }

  const fromDir = dirnamePosix(fromFilePath);
  const base = normalizePosix(path.posix.join(fromDir === '.' ? '' : fromDir, specifier));
  const ext = path.posix.extname(base);
  if (ext) {
    return knownFiles.has(base) ? base : null;
  }

  const exts = ['.ts', '.tsx', '.js', '.jsx'];
  for (const candidateExt of exts) {
    const candidate = `${base}${candidateExt}`;
    if (knownFiles.has(candidate)) {
      return candidate;
    }
  }

  for (const candidateExt of exts) {
    const candidate = normalizePosix(path.posix.join(base, `index${candidateExt}`));
    if (knownFiles.has(candidate)) {
      return candidate;
    }
  }

  return null;
}

function ensureNode(nodes: Record<string, GraphNode>, node: GraphNode): void {
  if (nodes[node.id]) {
    return;
  }
  nodes[node.id] = node;
}

function edgeKey(edge: GraphEdge): string {
  return `${edge.type}:${edge.from}=>${edge.to}`;
}

function addEdge(edges: GraphEdge[], seen: Set<string>, edge: GraphEdge): void {
  const key = edgeKey(edge);
  if (seen.has(key)) {
    return;
  }
  seen.add(key);
  edges.push(edge);
}

function entityNodeId(filePath: string, entity: Entity): string | null {
  if (entity.type === 'function' || entity.type === 'class') {
    return `${filePath}::${entity.name}`;
  }

  if (entity.type === 'method') {
    if (!entity.parent) {
      return null;
    }
    return `${filePath}::${entity.parent}.${entity.name}`;
  }

  // v1: only functions/classes/methods are indexed.
  return null;
}

function entityNodeType(entity: Entity): NodeType | null {
  if (entity.type === 'function') {
    return 'function';
  }
  if (entity.type === 'class') {
    return 'class';
  }
  if (entity.type === 'method') {
    return 'method';
  }
  return null;
}

export function buildGraph(parsedFiles: ParsedFile[]): CodeGraph {
  const nodes: Record<string, GraphNode> = Object.create(null);
  const edges: GraphEdge[] = [];
  const edgeSeen = new Set<string>();
  const knownFiles = new Set(parsedFiles.map((p) => p.path));

  // Directories + files + directory containment
  for (const file of parsedFiles) {
    const filePath = file.path;
    const fileDir = dirnamePosix(filePath);

    // Directory chain: src/a/b.ts -> ['src', 'src/a']
    if (fileDir !== '.' && fileDir !== '/') {
      const parts = fileDir.split('/');
      for (let i = 0; i < parts.length; i += 1) {
        const dirPath = parts.slice(0, i + 1).join('/');
        ensureNode(nodes, {
          id: dirPath,
          type: 'directory',
          name: basenamePosix(dirPath),
          path: dirPath,
          signature: null,
          docstring: null,
          line_range: null,
        });

        const parent = dirnamePosix(dirPath);
        if (parent !== '.' && parent !== '/') {
          addEdge(edges, edgeSeen, { from: parent, to: dirPath, type: 'contains' });
        }
      }
    }

    // File node
    ensureNode(nodes, {
      id: filePath,
      type: 'file',
      name: basenamePosix(filePath),
      path: filePath,
      signature: null,
      docstring: null,
      line_range: null,
    });

    if (fileDir !== '.' && fileDir !== '/') {
      addEdge(edges, edgeSeen, { from: fileDir, to: filePath, type: 'contains' });
    }
  }

  // Entity nodes
  for (const file of parsedFiles) {
    for (const entity of file.entities) {
      const id = entityNodeId(file.path, entity);
      const type = entityNodeType(entity);
      if (!id || !type) {
        continue;
      }

      ensureNode(nodes, {
        id,
        type,
        name: entity.name,
        path: file.path,
        signature: entity.signature,
        docstring: entity.docstring,
        line_range: [entity.line_start, entity.line_end],
      });
    }
  }

  // Entity containment edges
  for (const file of parsedFiles) {
    for (const entity of file.entities) {
      const id = entityNodeId(file.path, entity);
      const type = entityNodeType(entity);
      if (!id || !type) {
        continue;
      }

      if (type === 'class' || type === 'function') {
        addEdge(edges, edgeSeen, { from: file.path, to: id, type: 'contains' });
        continue;
      }

      if (type === 'method' && entity.parent) {
        const parentId = `${file.path}::${entity.parent}`;
        if (nodes[parentId]) {
          addEdge(edges, edgeSeen, { from: parentId, to: id, type: 'contains' });
        }
      }
    }
  }

  // Import edges (best-effort relative resolution)
  for (const file of parsedFiles) {
    for (const imp of file.imports) {
      if (imp.is_external) {
        continue;
      }
      const resolved = resolveRelativeImport(file.path, imp.from, knownFiles);
      if (!resolved) {
        continue;
      }
      addEdge(edges, edgeSeen, { from: file.path, to: resolved, type: 'imports' });
    }
  }

  return { nodes, edges };
}
