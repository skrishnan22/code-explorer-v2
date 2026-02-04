import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { discoverFiles } from '../src/indexer/discovery';
import { buildGraph } from '../src/indexer/graph';
import { parseFile } from '../src/indexer/parser';
import { buildExplorerTree } from '../src/indexer/tree';

function fixturePath(name: string): string {
  return path.resolve(__dirname, 'fixtures', name);
}

describe('buildExplorerTree', () => {
  it('creates an ExplorerIndex with roots, levels, and navigation fields', async () => {
    const repoRoot = fixturePath('graph-basic');
    const discovered = await discoverFiles(repoRoot);
    const parsed = await Promise.all(discovered.map(parseFile));
    const graph = buildGraph(parsed);

    const index = buildExplorerTree(graph, {
      repo_path: repoRoot,
      repo_name: 'graph-basic',
      indexed_at: new Date('2026-02-03T00:00:00Z').toISOString(),
      git_commit: null,
      file_count: discovered.length,
      entity_count: parsed.reduce((sum, f) => sum + f.entities.length, 0),
      index_version: 'dev',
    });

    expect(index.root_ids).toEqual(['src', 'shared.ts']);

    const src = index.nodes['src'];
    expect(src).toMatchObject({ type: 'directory', name: 'src', parent: null, is_expandable: true, level: 1 });

    const a = index.nodes['src/a.ts'];
    expect(a).toMatchObject({ type: 'file', parent: 'src', file_path: 'src/a.ts', is_expandable: true });
    expect(a.children).toContain('src/a.ts::a');

    const fn = index.nodes['src/a.ts::a'];
    expect(fn).toMatchObject({ type: 'function', parent: 'src/a.ts', file_path: 'src/a.ts' });

    const cls = index.nodes['src/b.ts::Box'];
    expect(cls).toMatchObject({ type: 'class', parent: 'src/b.ts', file_path: 'src/b.ts', is_expandable: true });

    const method = index.nodes['src/b.ts::Box.size'];
    expect(method).toMatchObject({ type: 'method', parent: 'src/b.ts::Box', file_path: 'src/b.ts', is_expandable: false });
  });
});
