import path from 'node:path';
import { describe, expect, it } from 'vitest';

import type { DiscoveredFile } from '../src/indexer/discovery';
import { parseFile } from '../src/indexer/parser';

function fixtureFile(relPath: string): DiscoveredFile {
  const absolutePath = path.resolve(__dirname, 'fixtures', relPath);
  const ext = path.extname(relPath).toLowerCase();
  const language =
    ext === '.ts'
      ? 'typescript'
      : ext === '.tsx'
        ? 'tsx'
        : ext === '.js'
          ? 'javascript'
          : ext === '.jsx'
            ? 'jsx'
            : 'unknown';

  return {
    path: relPath,
    absolutePath,
    language,
    sizeBytes: 0,
  };
}

describe('parseFile (tree-sitter)', () => {
  it('extracts imports + entities from TypeScript', async () => {
    const parsed = await parseFile(fixtureFile('parser-ts/basic.ts'));

    expect(parsed.imports).toEqual([
      {
        from: 'react',
        symbols: ['React', 'useState as useSt'],
        is_external: true,
        is_type_only: false,
      },
      {
        from: './types',
        symbols: ['Foo'],
        is_external: false,
        is_type_only: true,
      },
      {
        from: '../bar',
        symbols: ['bar'],
        is_external: false,
        is_type_only: false,
      },
      {
        from: './utils',
        symbols: ['* as utils'],
        is_external: false,
        is_type_only: false,
      },
      {
        from: './side-effects',
        symbols: [],
        is_external: false,
        is_type_only: false,
      },
    ]);

    const byName = new Map(parsed.entities.map((e) => [`${e.type}:${e.name}:${e.parent ?? ''}`, e]));

    const add = byName.get('function:add:');
    expect(add).toBeTruthy();
    expect(add?.docstring).toBe('Adds two numbers.');
    expect(add?.signature).toContain('function add');

    const mul = byName.get('function:mul:');
    expect(mul).toBeTruthy();
    expect(mul?.signature).toContain('mul =');

    const greeter = byName.get('class:Greeter:');
    expect(greeter).toBeTruthy();
    expect(greeter?.docstring).toBe('Greeter class.');
    expect(greeter?.children).toEqual(['greet', 'secret', 'ping']);

    const greet = byName.get('method:greet:Greeter');
    expect(greet?.visibility).toBe('public');
    expect(greet?.signature).toContain('public');

    const secret = byName.get('method:secret:Greeter');
    expect(secret?.visibility).toBe('private');

    const ping = byName.get('method:ping:Greeter');
    expect(ping?.visibility).toBe('protected');
    expect(ping?.signature).toContain('async');
  });

  it('extracts imports + entities from JavaScript', async () => {
    const parsed = await parseFile(fixtureFile('parser-js/basic.js'));

    expect(parsed.imports).toEqual([
      {
        from: './thing',
        symbols: ['thing as t'],
        is_external: false,
        is_type_only: false,
      },
    ]);

    const byName = new Map(parsed.entities.map((e) => [`${e.type}:${e.name}:${e.parent ?? ''}`, e]));

    const hi = byName.get('function:hi:');
    expect(hi?.docstring).toBe('Say hi.');

    const box = byName.get('class:Box:');
    expect(box?.children).toEqual(['size']);

    const size = byName.get('method:size:Box');
    expect(size?.docstring).toBe('size');
  });
});
