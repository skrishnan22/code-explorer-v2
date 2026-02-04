import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { discoverFiles } from '../src/indexer/discovery';
import { buildGraph } from '../src/indexer/graph';
import { parseFile } from '../src/indexer/parser';

function fixturePath(name: string): string {
  return path.resolve(__dirname, 'fixtures', name);
}

function hasEdge(edges: Array<{ from: string; to: string; type: string }>, edge: { from: string; to: string; type: string }): boolean {
  return edges.some((e) => e.from === edge.from && e.to === edge.to && e.type === edge.type);
}

describe('buildGraph', () => {
  it('creates directory/file/entity nodes and contains/import edges', async () => {
    const repoRoot = fixturePath('graph-basic');
    const discovered = await discoverFiles(repoRoot);
    const parsed = await Promise.all(discovered.map(parseFile));

    const graph = buildGraph(parsed);

    expect(graph.nodes['src']).toMatchObject({ type: 'directory', name: 'src', path: 'src' });
    expect(graph.nodes['src/c']).toMatchObject({ type: 'directory', name: 'c', path: 'src/c' });

    expect(graph.nodes['src/a.ts']).toMatchObject({ type: 'file', name: 'a.ts', path: 'src/a.ts' });
    expect(graph.nodes['src/c/index.ts']).toMatchObject({ type: 'file', name: 'index.ts', path: 'src/c/index.ts' });
    expect(graph.nodes['shared.ts']).toMatchObject({ type: 'file', name: 'shared.ts', path: 'shared.ts' });

    expect(graph.nodes['src/b.ts::Box']).toMatchObject({ type: 'class', name: 'Box', path: 'src/b.ts' });
    expect(graph.nodes['src/b.ts::Box.size']).toMatchObject({ type: 'method', name: 'size', path: 'src/b.ts' });

    expect(hasEdge(graph.edges, { from: 'src', to: 'src/a.ts', type: 'contains' })).toBe(true);
    expect(hasEdge(graph.edges, { from: 'src', to: 'src/c', type: 'contains' })).toBe(true);
    expect(hasEdge(graph.edges, { from: 'src/c', to: 'src/c/index.ts', type: 'contains' })).toBe(true);

    expect(hasEdge(graph.edges, { from: 'src/b.ts', to: 'src/b.ts::Box', type: 'contains' })).toBe(true);
    expect(hasEdge(graph.edges, { from: 'src/b.ts::Box', to: 'src/b.ts::Box.size', type: 'contains' })).toBe(true);

    // Import resolution
    expect(hasEdge(graph.edges, { from: 'src/a.ts', to: 'src/types.ts', type: 'imports' })).toBe(true);
    expect(hasEdge(graph.edges, { from: 'src/a.ts', to: 'src/b.ts', type: 'imports' })).toBe(true);
    expect(hasEdge(graph.edges, { from: 'src/a.ts', to: 'src/c/index.ts', type: 'imports' })).toBe(true);
    expect(hasEdge(graph.edges, { from: 'src/a.ts', to: 'shared.ts', type: 'imports' })).toBe(true);

    // External imports are not added to the graph in v1
    expect(hasEdge(graph.edges, { from: 'src/a.ts', to: 'lodash', type: 'imports' })).toBe(false);
  });
});
