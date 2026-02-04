#!/usr/bin/env node

import fs from 'node:fs/promises';
import path from 'node:path';

import { helpText } from './cli/usage';

import { buildIndex } from './indexer/indexer';
import {
  aggregateExternalEdges,
  aggregateGroupEdges,
  addModuleSlices,
  detectExternalSystems,
  filterGroupEdges,
  mapExternalImports,
  projectGroupMemberships,
  requestGrouping,
  validateAndRepairGrouping,
} from './indexer/grouping';
import { getIndexPath, isIndexStale, loadIndex, saveIndex } from './indexer/storage';

function readPackageVersion(): string {
  // dist/cli.js sits one directory below package.json
  // so this path stays correct after compilation.
  const pkg = require('../package.json') as { version?: string };
  return pkg.version ?? '0.0.0';
}

type ParsedArgs = {
  positionals: string[];
  flags: Record<string, string | boolean>;
};

function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = Object.create(null);

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] as string;

    if (arg === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }

    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const rawKey = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      const key = rawKey.trim();
      const valueFromEq = eq === -1 ? null : arg.slice(eq + 1);

      if (valueFromEq !== null) {
        flags[key] = valueFromEq;
        continue;
      }

      // Boolean flags
      if (key === 'force' || key === 'no-enrich' || key === 'help' || key === 'version') {
        flags[key] = true;
        continue;
      }

      // Value flags
      if (key === 'depth' || key === 'out') {
        const next = argv[i + 1];
        if (!next || next.startsWith('-')) {
          flags[key] = '';
          continue;
        }
        flags[key] = next;
        i += 1;
        continue;
      }

      flags[key] = true;
      continue;
    }

    if (arg.startsWith('-') && arg.length > 1) {
      if (arg === '-h') {
        flags.help = true;
        continue;
      }
      if (arg === '-v') {
        flags.version = true;
        continue;
      }
      positionals.push(arg);
      continue;
    }

    positionals.push(arg);
  }

  return { positionals, flags };
}

function parsePositiveInt(value: string): number | null {
  if (!value) {
    return null;
  }
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n <= 0) {
    return null;
  }
  return n;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function requireRepoPath(positionals: string[], command: string): string | null {
  const repoPath = positionals[0];
  if (!repoPath) {
    process.stderr.write(`Missing <repo_path> for '${command}'.\n\n${helpText()}\n`);
    return null;
  }
  return repoPath;
}

async function runIndex(args: ParsedArgs): Promise<number> {
  const repoPath = requireRepoPath(args.positionals, 'index');
  if (!repoPath) {
    return 1;
  }

  const force = args.flags.force === true;
  const depth = typeof args.flags.depth === 'string' ? parsePositiveInt(args.flags.depth) : null;
  if (args.flags.depth !== undefined && depth === null) {
    process.stderr.write('Invalid --depth (expected positive integer).\n');
    return 1;
  }

  const repoRoot = path.resolve(repoPath);
  const indexPath = getIndexPath(repoRoot);

  if (!force && (await fileExists(indexPath))) {
    const existing = await loadIndex(indexPath);
    const stale = await isIndexStale(existing, repoRoot);
    if (!stale) {
      process.stdout.write(`Index is fresh: ${indexPath}\n`);
      return 0;
    }
  }

  const index = await buildIndex(repoRoot, { depth });
  await saveIndex(index, indexPath);

  const parseFailures = index.meta.parse_failures?.count ?? 0;
  const suffix = parseFailures > 0 ? ` (parse failures: ${parseFailures})` : '';
  process.stdout.write(
    `Indexed ${index.meta.file_count} files, ${index.meta.entity_count} entities -> ${indexPath}${suffix}\n`,
  );

  if (parseFailures > 0) {
    process.stderr.write(
      `Warning: ${parseFailures} files failed to parse; those files have no entities/import edges.\n`,
    );
  }
  return 0;
}

async function runStatus(args: ParsedArgs): Promise<number> {
  const repoPath = requireRepoPath(args.positionals, 'status');
  if (!repoPath) {
    return 1;
  }

  const repoRoot = path.resolve(repoPath);
  const indexPath = getIndexPath(repoRoot);
  if (!(await fileExists(indexPath))) {
    process.stderr.write(`No index found at ${indexPath}\n`);
    return 1;
  }

  const index = await loadIndex(indexPath);
  const stale = await isIndexStale(index, repoRoot);

  process.stdout.write(
    [
      `Repo: ${repoRoot}`,
      `Index: ${indexPath}`,
      `Indexed at: ${index.meta.indexed_at}`,
      `Git commit: ${index.meta.git_commit ?? '(none)'}`,
      `Files: ${index.meta.file_count}`,
      `Entities: ${index.meta.entity_count}`,
      `Parse failures: ${index.meta.parse_failures?.count ?? 0}`,
      `Index version: ${index.meta.index_version}`,
      `Stale: ${stale ? 'yes' : 'no'}`,
    ].join('\n') + '\n',
  );
  return 0;
}

async function runExport(args: ParsedArgs): Promise<number> {
  const repoPath = requireRepoPath(args.positionals, 'export');
  if (!repoPath) {
    return 1;
  }

  const repoRoot = path.resolve(repoPath);
  const indexPath = getIndexPath(repoRoot);
  if (!(await fileExists(indexPath))) {
    process.stderr.write(`No index found at ${indexPath}\n`);
    return 1;
  }

  const index = await loadIndex(indexPath);
  const outPath = typeof args.flags.out === 'string' && args.flags.out.length > 0 ? path.resolve(args.flags.out) : null;

  if (!outPath) {
    process.stdout.write(`${JSON.stringify(index, null, 2)}\n`);
    return 0;
  }

  await saveIndex(index, outPath);
  process.stdout.write(`Exported index -> ${outPath}\n`);
  return 0;
}

async function runGroup(args: ParsedArgs): Promise<number> {
  const repoPath = requireRepoPath(args.positionals, 'group');
  if (!repoPath) {
    return 1;
  }

  const repoRoot = path.resolve(repoPath);
  const indexPath = getIndexPath(repoRoot);
  if (!(await fileExists(indexPath))) {
    process.stderr.write(`No index found at ${indexPath}\n`);
    return 1;
  }

  const index = await loadIndex(indexPath);
  const externalSystems = await detectExternalSystems(repoRoot);
  const externalSystemIds = externalSystems.map((system) => system.id);

  let grouping;
  try {
    grouping = await requestGrouping(index.inventory, index.graph, {
      repoName: index.meta.repo_name,
      externalSystems: externalSystemIds,
    });
  } catch (err) {
    process.stderr.write(`Grouping failed: ${(err as Error).message}\n`);
    return 1;
  }

  const candidateIds = new Set(grouping.candidates.map((candidate) => candidate.id));
  const validated = await validateAndRepairGrouping(grouping.raw, {
    candidates: grouping.candidates,
    candidateIds,
    externalSystems: externalSystemIds,
    themeMin: 5,
    themeMax: 12,
  });

  if (!validated.ok) {
    process.stderr.write('Grouping JSON failed validation:\n');
    for (const error of validated.errors) {
      process.stderr.write(`- ${error}\n`);
    }
    return 1;
  }

  const groupedIndex = addModuleSlices(validated.index, index.inventory, {
    minMembers: 2,
    maxModules: 6,
  });

  const membership = projectGroupMemberships(groupedIndex, index.inventory, {
    ownerTypes: ['component'],
  });
  const internalEdges = aggregateGroupEdges(index.graph, membership.fileOwners);
  const filteredInternalEdges = filterGroupEdges(internalEdges, { minWeight: 1, maxOutgoing: 8 });

  let edges = filteredInternalEdges;
  if (externalSystems.length > 0) {
    const externalImports = await mapExternalImports(repoRoot, index.inventory, externalSystems);
    const externalGroupIds = new Set(
      Object.entries(groupedIndex.nodes)
        .filter(([, node]) => (node as { type?: string }).type === 'external')
        .map(([id]) => id),
    );

    if (externalGroupIds.size > 0) {
      const externalEdges = aggregateExternalEdges(membership.fileOwners, externalImports, externalGroupIds);
      edges = edges.concat(externalEdges);
    }
  }

  const groupedIndexWithEdges = {
    ...index,
    groups: {
      ...groupedIndex,
      edges,
    },
  };

  await saveIndex(groupedIndexWithEdges, indexPath);
  process.stdout.write(
    `Grouped ${Object.keys(groupedIndexWithEdges.groups.nodes).length} groups -> ${indexPath}\n`,
  );
  return 0;
}

export async function main(argv: string[]): Promise<number> {
  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(`${helpText()}\n`);
    return 0;
  }

  if (argv.includes('--version') || argv.includes('-v')) {
    process.stdout.write(`${readPackageVersion()}\n`);
    return 0;
  }

  const [command, ...rest] = argv;
  if (command !== 'index' && command !== 'status' && command !== 'export' && command !== 'group') {
    process.stderr.write(`Unknown command: ${command}\n\n${helpText()}\n`);
    return 1;
  }

  const parsed = parseArgs(rest);
  if (parsed.flags.help === true) {
    process.stdout.write(`${helpText()}\n`);
    return 0;
  }
  if (parsed.flags.version === true) {
    process.stdout.write(`${readPackageVersion()}\n`);
    return 0;
  }

  if (command === 'index') {
    return runIndex(parsed);
  }
  if (command === 'status') {
    return runStatus(parsed);
  }
  if (command === 'export') {
    return runExport(parsed);
  }
  return runGroup(parsed);
}

if (require.main === module) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    });
}
