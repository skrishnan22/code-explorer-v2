import { describe, expect, it, vi } from 'vitest';

const baseCandidate = {
  id: 'src/a.ts',
  name: 'a.ts',
  path: 'src/a.ts',
  type: 'file' as const,
  signals: [],
  import_in: 0,
  import_out: 0,
  file_count: 1,
};

const validGroupingJson = JSON.stringify({
  root_ids: ['theme/core'],
  groups: [
    {
      id: 'theme/core',
      type: 'theme',
      name: 'Core',
      summary: null,
      description: null,
      children: ['component/core'],
      members: [],
    },
    {
      id: 'component/core',
      type: 'component',
      name: 'Core',
      summary: null,
      description: null,
      children: [],
      members: ['src/a.ts'],
    },
  ],
});

describe('grouping validation', () => {
  it('accepts a valid grouping payload', async () => {
    const { validateGroupingOutput } = await import('../src/indexer/grouping');
    const result = validateGroupingOutput(validGroupingJson, {
      candidateIds: new Set(['src/a.ts']),
      themeMin: 1,
      themeMax: 5,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.index.root_ids).toEqual(['theme/core']);
      expect(result.index.nodes['component/core'].members).toEqual(['src/a.ts']);
    }
  });

  it('rejects unknown members', async () => {
    const { validateGroupingOutput } = await import('../src/indexer/grouping');
    const invalidJson = JSON.stringify({
      root_ids: ['theme/core'],
      groups: [
        {
          id: 'theme/core',
          type: 'theme',
          name: 'Core',
          summary: null,
          description: null,
          children: ['component/core'],
          members: [],
        },
        {
          id: 'component/core',
          type: 'component',
          name: 'Core',
          summary: null,
          description: null,
          children: [],
          members: ['unknown.ts'],
        },
      ],
    });

    const result = validateGroupingOutput(invalidJson, {
      candidateIds: new Set(['src/a.ts']),
      themeMin: 1,
      themeMax: 5,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join('\n')).toContain("unknown member 'unknown.ts'");
    }
  });
});

describe('grouping repair', () => {
  it('repairs invalid JSON via the LLM callback', async () => {
    vi.resetModules();
    vi.doMock('../src/indexer/llm', () => ({
      callLlmObject: async () => JSON.parse(validGroupingJson),
    }));

    const { validateAndRepairGrouping } = await import('../src/indexer/grouping');
    const result = await validateAndRepairGrouping('not json', {
      candidates: [baseCandidate],
      candidateIds: new Set(['src/a.ts']),
      themeMin: 1,
      themeMax: 5,
      maxRetries: 1,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.attempts).toBe(1);
    }

    vi.doUnmock('../src/indexer/llm');
    vi.resetModules();
  });
});

describe('group edge aggregation', () => {
  it('aggregates import edges by group ownership', async () => {
    const { aggregateGroupEdges } = await import('../src/indexer/grouping');
    const graph = {
      nodes: {},
      edges: [
        { from: 'src/a.ts', to: 'src/b.ts', type: 'imports' as const },
        { from: 'src/a.ts', to: 'src/b.ts', type: 'imports' as const },
        { from: 'src/a.ts', to: 'src/c.ts', type: 'imports' as const },
      ],
    };

    const fileOwners = new Map([
      ['src/a.ts', 'component/core'],
      ['src/b.ts', 'component/utils'],
      ['src/c.ts', 'component/utils'],
    ]);

    const edges = aggregateGroupEdges(graph, fileOwners, { sampleLimit: 2 });
    expect(edges).toHaveLength(1);
    expect(edges[0]?.from).toBe('component/core');
    expect(edges[0]?.to).toBe('component/utils');
    expect(edges[0]?.weight).toBe(3);
    expect(edges[0]?.sample_paths?.length).toBe(2);
  });
});
