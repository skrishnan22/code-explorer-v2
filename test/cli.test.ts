import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { main } from '../src/cli';
import { getIndexPath } from '../src/indexer/storage';

async function mkTempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

function fixturePath(name: string): string {
  return path.resolve(__dirname, 'fixtures', name);
}

describe('cli', () => {
  it('indexes, reports status, and exports an index', async () => {
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true as any);
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true as any);

    const repoPath = await mkTempDir('code-explorer-v2-cli-');
    try {
      await fs.cp(fixturePath('graph-basic'), repoPath, { recursive: true });

      const indexExit = await main(['index', repoPath]);
      expect(indexExit).toBe(0);

      const indexPath = getIndexPath(repoPath);
      const stat = await fs.stat(indexPath);
      expect(stat.isFile()).toBe(true);

      const statusExit = await main(['status', repoPath]);
      expect(statusExit).toBe(0);

      const outPath = path.join(repoPath, 'export.json');
      const exportExit = await main(['export', repoPath, '--out', outPath]);
      expect(exportExit).toBe(0);

      const outStat = await fs.stat(outPath);
      expect(outStat.isFile()).toBe(true);
    } finally {
      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
      await fs.rm(repoPath, { recursive: true, force: true });
    }
  });
});
