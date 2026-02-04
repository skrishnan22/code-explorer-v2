import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { discoverFiles } from '../src/indexer/discovery';

function fixturePath(name: string): string {
  return path.resolve(__dirname, 'fixtures', name);
}

describe('discoverFiles', () => {
  it('discovers TS/TSX/JS/JSX and respects .gitignore + default excludes', async () => {
    const repoRoot = fixturePath('discovery-basic');
    const files = await discoverFiles(repoRoot);
    const paths = files.map((f) => f.path);

    expect(paths).toEqual(['large.ts', 'src/included.ts', 'src/included.tsx']);

    const byPath = new Map(files.map((f) => [f.path, f]));
    expect(byPath.get('src/included.ts')?.language).toBe('typescript');
    expect(byPath.get('src/included.tsx')?.language).toBe('tsx');
  });

  it('filters by maxFileSizeBytes', async () => {
    const repoRoot = fixturePath('discovery-basic');
    const largeAbs = path.join(repoRoot, 'large.ts');
    const stat = await fs.stat(largeAbs);

    const files = await discoverFiles(repoRoot, { maxFileSizeBytes: stat.size - 1 });
    const paths = files.map((f) => f.path);
    expect(paths).toEqual(['src/included.ts', 'src/included.tsx']);
  });

  it('can disable .gitignore processing', async () => {
    const repoRoot = fixturePath('discovery-basic');
    const files = await discoverFiles(repoRoot, { respectGitignore: false });
    const paths = files.map((f) => f.path);

    expect(paths).toContain('ignored_dir/skip.ts');
    expect(paths).toContain('src/ignored_file.ts');
  });

  it('applies excludePatterns', async () => {
    const repoRoot = fixturePath('discovery-basic');
    const files = await discoverFiles(repoRoot, { excludePatterns: ['src/included.tsx'] });
    const paths = files.map((f) => f.path);

    expect(paths).toEqual(['large.ts', 'src/included.ts']);
  });
});
