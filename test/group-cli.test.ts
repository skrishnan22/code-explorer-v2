import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { getIndexPath, loadIndex } from '../src/indexer/storage';

async function mkTempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

function fixturePath(name: string): string {
  return path.resolve(__dirname, 'fixtures', name);
}

function mockGroupingResponse(prompt: { user: string }): string {
  const start = prompt.user.indexOf('{');
  const payload = JSON.parse(prompt.user.slice(start)) as { candidates: Array<{ id: string }> };
  const memberId = payload.candidates[0]?.id ?? 'src/a.ts';

  const themes = Array.from({ length: 5 }, (_, index) => `theme/core-${index + 1}`);
  const components = themes.map((themeId) => themeId.replace('theme/', 'component/'));
  const groups = themes.map((themeId, index) => ({
    id: themeId,
    type: 'theme',
    name: `Core ${index + 1}`,
    summary: null,
    description: null,
    children: [components[index] as string],
    members: [] as string[],
  })).concat(
    components.map((componentId, index) => ({
      id: componentId,
      type: 'component',
      name: `Core ${index + 1}`,
      summary: null,
      description: null,
      children: [],
      members: [memberId],
    })),
  );

  return JSON.stringify({
    root_ids: themes,
    groups,
  });
}

describe('cli group', () => {
  it('adds groups to an existing index', async () => {
    vi.resetModules();
    vi.doMock('../src/indexer/llm', () => ({
      callLlmObject: async (prompt: { user: string }) => JSON.parse(mockGroupingResponse(prompt)),
    }));

    const { main } = await import('../src/cli');
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true as any);
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true as any);

    const repoPath = await mkTempDir('code-explorer-v2-cli-group-');
    try {
      await fs.cp(fixturePath('graph-basic'), repoPath, { recursive: true });

      const indexExit = await main(['index', repoPath]);
      expect(indexExit).toBe(0);

      const groupExit = await main(['group', repoPath]);
      expect(groupExit).toBe(0);

      const indexPath = getIndexPath(repoPath);
      const grouped = await loadIndex(indexPath);
      expect(grouped.groups).toBeTruthy();
      expect(grouped.groups?.root_ids.length).toBe(5);
      expect(Object.keys(grouped.groups?.nodes ?? {})).toContain('component/core-1');
    } finally {
      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
      await fs.rm(repoPath, { recursive: true, force: true });
      vi.doUnmock('../src/indexer/llm');
      vi.resetModules();
    }
  });
});
