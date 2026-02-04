import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

async function mkTempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

describe('buildIndex', () => {
  it('does not fail the whole index when a file parse throws', async () => {
    vi.resetModules();
    vi.doMock('../src/indexer/parser', () => ({
      parseFile: async () => {
        throw new Error('boom');
      },
    }));

    const { buildIndex } = await import('../src/indexer/indexer');

    const repoPath = await mkTempDir('code-explorer-v2-resilience-');
    try {
      await fs.mkdir(path.join(repoPath, 'src'), { recursive: true });
      await fs.writeFile(path.join(repoPath, 'src', 'a.ts'), 'export const a = 1\n', 'utf8');

      const index = await buildIndex(repoPath);

      expect(index.meta.file_count).toBe(1);
      expect(index.meta.parse_failures?.count).toBe(1);
      expect(index.meta.parse_failures?.sample_paths).toEqual(['src/a.ts']);

      expect(index.graph.nodes['src/a.ts']).toBeTruthy();
      expect(index.inventory.nodes['src/a.ts']).toBeTruthy();
    } finally {
      await fs.rm(repoPath, { recursive: true, force: true });
      vi.doUnmock('../src/indexer/parser');
      vi.resetModules();
    }
  });
});
