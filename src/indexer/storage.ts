import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import type { ExplorerIndex } from './tree';
import type { CodeGraph } from './graph';
import type { GroupIndex } from './grouping';

export interface CodemapIndex {
  meta: ExplorerIndex['meta'];
  inventory: ExplorerIndex;
  graph: CodeGraph;
  groups?: GroupIndex;
}

export async function saveIndex(index: CodemapIndex, outputPath: string): Promise<void> {
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  const json = JSON.stringify(index, null, 2);
  await fs.writeFile(outputPath, `${json}\n`, 'utf8');
}

export async function loadIndex(indexPath: string): Promise<CodemapIndex> {
  const raw = await fs.readFile(indexPath, 'utf8');
  return JSON.parse(raw) as CodemapIndex;
}

export function getIndexPath(repoPath: string): string {
  return path.join(path.resolve(repoPath), '.code-explorer', 'index.json');
}

export interface RepoState {
  git_commit: string | null;
}

const execFileAsync = promisify(execFile);

export async function getRepoState(repoPath: string): Promise<RepoState> {
  // v1: best-effort git commit. If not a git repo, store null.
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
      cwd: repoPath,
      encoding: 'utf8',
      windowsHide: true,
    });
    const commit = stdout.trim();
    return { git_commit: commit.length > 0 ? commit : null };
  } catch {
    return { git_commit: null };
  }
}

export async function isIndexStale(index: CodemapIndex, repoPath: string): Promise<boolean> {
  const current = await getRepoState(repoPath);
  return index.meta.git_commit !== current.git_commit;
}
