import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

import {
  getIndexPath,
  isIndexStale,
  loadIndex,
  saveIndex,
  type CodemapIndex,
} from '../src/indexer/storage';

const execFileAsync = promisify(execFile);

async function mkTempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

async function initGitRepoWithCommit(): Promise<{ repoPath: string; commit: string }> {
  const repoPath = await mkTempDir('code-explorer-v2-git-');
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };

  await execFileAsync('git', ['init'], { cwd: repoPath, env, encoding: 'utf8', windowsHide: true });

  await fs.writeFile(path.join(repoPath, 'README.md'), 'hello\n', 'utf8');
  await execFileAsync('git', ['add', 'README.md'], { cwd: repoPath, env, encoding: 'utf8', windowsHide: true });
  await execFileAsync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-m', 'init'],
    { cwd: repoPath, env, encoding: 'utf8', windowsHide: true },
  );

  const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: repoPath, env, encoding: 'utf8', windowsHide: true });
  return { repoPath, commit: stdout.trim() };
}

function makeIndex(meta: CodemapIndex['meta']): CodemapIndex {
  const inventory = {
    meta,
    root_ids: [],
    nodes: {},
  };

  return {
    meta,
    inventory,
    graph: { nodes: {}, edges: [] },
  };
}

describe('storage', () => {
  it('saves and loads index JSON at the default path', async () => {
    const repoPath = await mkTempDir('code-explorer-v2-repo-');
    try {
      const outPath = getIndexPath(repoPath);
      const meta = {
        repo_path: repoPath,
        repo_name: 'tmp',
        indexed_at: new Date('2026-02-03T00:00:00Z').toISOString(),
        git_commit: null,
        file_count: 0,
        entity_count: 0,
        index_version: 'test',
      };
      const index = makeIndex(meta);

      await saveIndex(index, outPath);
      const loaded = await loadIndex(outPath);

      expect(loaded.meta.repo_name).toBe('tmp');
      expect(loaded.meta.index_version).toBe('test');

      const stat = await fs.stat(outPath);
      expect(stat.isFile()).toBe(true);
    } finally {
      await fs.rm(repoPath, { recursive: true, force: true });
    }
  });

  it('detects staleness by git commit (v1)', async () => {
    const { repoPath, commit } = await initGitRepoWithCommit();
    try {
      const baseMeta = {
        repo_path: repoPath,
        repo_name: 'git-fixture',
        indexed_at: new Date('2026-02-03T00:00:00Z').toISOString(),
        git_commit: commit,
        file_count: 0,
        entity_count: 0,
        index_version: 'test',
      };

      expect(await isIndexStale(makeIndex(baseMeta), repoPath)).toBe(false);
      expect(
        await isIndexStale(
          makeIndex({
            ...baseMeta,
            git_commit: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
          }),
          repoPath,
        ),
      ).toBe(true);
    } finally {
      await fs.rm(repoPath, { recursive: true, force: true });
    }
  });
});
