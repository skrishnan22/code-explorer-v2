import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { CodeGraph } from './graph';
import type { ExplorerIndex } from './tree';
import { jsonSchema } from 'ai';

import { callLlmObject, type LlmConfig, type LlmPrompt } from './llm';

export type GroupType = 'theme' | 'component' | 'module' | 'external';
export type GroupEdgeType = 'imports' | 'uses_external';

export interface GroupNode {
  id: string;
  type: GroupType;
  name: string;
  summary: string | null;
  description: string | null;
  children: string[];
  members: string[];
}

export interface GroupEdge {
  from: string;
  to: string;
  type: GroupEdgeType;
  weight: number;
  sample_paths?: string[];
}

interface GroupingOutput {
  root_ids: string[];
  groups: GroupNode[];
}

export interface GroupIndex {
  root_ids: string[];
  nodes: Record<string, GroupNode>;
  edges: GroupEdge[];
}

export type GroupCandidateType = 'directory' | 'file';

export interface GroupCandidate {
  id: string;
  name: string;
  path: string;
  type: GroupCandidateType;
  signals: string[];
  import_in: number;
  import_out: number;
  file_count: number;
}

export interface GroupCandidateOptions {
  maxCandidates?: number;
  maxEntrypoints?: number;
  maxHighDegreeFiles?: number;
}

export interface GroupingPromptConfig {
  repoName: string;
  candidates: GroupCandidate[];
  externalSystems?: string[];
  themeMin?: number;
  themeMax?: number;
}

export interface GroupingRequestOptions {
  repoName?: string;
  externalSystems?: string[];
  themeMin?: number;
  themeMax?: number;
  llm?: LlmConfig;
  candidateOptions?: GroupCandidateOptions;
}

export interface GroupingRequestResult {
  candidates: GroupCandidate[];
  prompt: LlmPrompt;
  raw: string;
}

export interface GroupingValidationOptions {
  candidateIds: Set<string>;
  themeMin?: number;
  themeMax?: number;
}

export interface GroupingRepairPromptConfig {
  candidates: GroupCandidate[];
  previousOutput: string;
  errors: string[];
  themeMin?: number;
  themeMax?: number;
  externalSystems?: string[];
}

export interface GroupingRepairOptions extends GroupingValidationOptions {
  candidates: GroupCandidate[];
  externalSystems?: string[];
  llm?: LlmConfig;
  maxRetries?: number;
}

export type GroupingValidationResult =
  | { ok: true; index: GroupIndex; raw: string; attempts: number }
  | { ok: false; errors: string[]; raw: string; attempts: number };

export interface MembershipProjection {
  fileOwners: Map<string, string>;
  primaryMembers: Record<string, string[]>;
  sharedMembers: Record<string, string[]>;
}

export interface MembershipProjectionOptions {
  ownerTypes?: GroupType[];
}

export interface GroupEdgeAggregationOptions {
  sampleLimit?: number;
}

export interface GroupEdgeFilterOptions {
  minWeight?: number;
  maxOutgoing?: number;
}

export interface ModuleSliceOptions {
  minMembers?: number;
  maxModules?: number;
}

export interface ExternalSystem {
  id: string;
  name: string;
  packages: string[];
}

const STRUCTURAL_ROOTS = ['src', 'app', 'lib', 'packages', 'apps'];
const ENTRYPOINT_BASENAMES = new Set([
  'index.ts',
  'index.tsx',
  'main.ts',
  'main.tsx',
  'app.ts',
  'app.tsx',
  'server.ts',
  'server.tsx',
  'cli.ts',
  'cli.tsx',
  'routes.ts',
  'router.ts',
]);

const EXTERNAL_SYSTEM_CATALOG: ExternalSystem[] = [
  { id: 'postgres', name: 'Postgres', packages: ['pg', 'postgres', '@neondatabase/serverless'] },
  { id: 'mysql', name: 'MySQL', packages: ['mysql', 'mysql2', 'mariadb'] },
  { id: 'redis', name: 'Redis', packages: ['redis', 'ioredis'] },
  { id: 'mongodb', name: 'MongoDB', packages: ['mongodb', 'mongoose'] },
  { id: 'kafka', name: 'Kafka', packages: ['kafkajs', 'kafka-node'] },
  { id: 'rabbitmq', name: 'RabbitMQ', packages: ['amqplib'] },
  { id: 'stripe', name: 'Stripe', packages: ['stripe'] },
  { id: 'sentry', name: 'Sentry', packages: ['@sentry/node', '@sentry/react', '@sentry/browser'] },
  { id: 'elasticsearch', name: 'Elasticsearch', packages: ['@elastic/elasticsearch'] },
];

const GROUPING_SCHEMA = jsonSchema<GroupingOutput>({
  type: 'object',
  additionalProperties: false,
  required: ['root_ids', 'groups'],
  properties: {
    root_ids: {
      type: 'array',
      items: { type: 'string' },
    },
    groups: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'type', 'name', 'summary', 'description', 'children', 'members'],
        properties: {
          id: { type: 'string' },
          type: { type: 'string', enum: ['theme', 'component', 'module', 'external'] },
          name: { type: 'string' },
          summary: { type: ['string', 'null'] },
          description: { type: ['string', 'null'] },
          children: { type: 'array', items: { type: 'string' } },
          members: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
});

function basenamePosix(p: string): string {
  return p.includes('/') ? p.slice(p.lastIndexOf('/') + 1) : p;
}

function isEntrypointPath(filePath: string): boolean {
  const base = basenamePosix(filePath);
  if (ENTRYPOINT_BASENAMES.has(base)) {
    return true;
  }
  return filePath.startsWith('bin/') || filePath.includes('/bin/');
}

function computeImportDegrees(graph: CodeGraph): {
  inByFile: Map<string, number>;
  outByFile: Map<string, number>;
} {
  const inByFile = new Map<string, number>();
  const outByFile = new Map<string, number>();
  for (const edge of graph.edges) {
    if (edge.type !== 'imports') {
      continue;
    }
    outByFile.set(edge.from, (outByFile.get(edge.from) ?? 0) + 1);
    inByFile.set(edge.to, (inByFile.get(edge.to) ?? 0) + 1);
  }
  return { inByFile, outByFile };
}

function collectDescendantFiles(index: ExplorerIndex, startId: string, memo: Map<string, string[]>): string[] {
  const cached = memo.get(startId);
  if (cached) {
    return cached;
  }

  const node = index.nodes[startId];
  if (!node) {
    memo.set(startId, []);
    return [];
  }

  if (node.type === 'file') {
    const files = [node.id];
    memo.set(startId, files);
    return files;
  }

  if (node.type !== 'directory') {
    memo.set(startId, []);
    return [];
  }

  const files: string[] = [];
  for (const childId of node.children) {
    const child = index.nodes[childId];
    if (!child || (child.type !== 'directory' && child.type !== 'file')) {
      continue;
    }
    files.push(...collectDescendantFiles(index, childId, memo));
  }

  memo.set(startId, files);
  return files;
}

function candidatePriority(candidate: GroupCandidate): [number, number, number, number, string] {
  const degree = candidate.import_in + candidate.import_out;
  const typeScore = candidate.type === 'directory' ? 2 : 1;
  const entrypointScore = candidate.signals.includes('entrypoint') ? 1 : 0;
  return [typeScore, degree, candidate.file_count, entrypointScore, candidate.id];
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function findPackageJsonPaths(repoPath: string): Promise<string[]> {
  const rootPath = path.join(repoPath, 'package.json');
  const paths: string[] = [];

  if (await pathExists(rootPath)) {
    paths.push(rootPath);
  }

  for (const dir of ['packages', 'apps']) {
    const base = path.join(repoPath, dir);
    if (!(await pathExists(base))) {
      continue;
    }

    const entries = await fs.readdir(base, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const pkgPath = path.join(base, entry.name, 'package.json');
      if (await pathExists(pkgPath)) {
        paths.push(pkgPath);
      }
    }
  }

  return paths;
}

function collectDependencyNames(raw: unknown): string[] {
  if (!raw || typeof raw !== 'object') {
    return [];
  }

  const obj = raw as Record<string, unknown>;
  const deps = [obj.dependencies, obj.devDependencies, obj.optionalDependencies, obj.peerDependencies];
  const names: string[] = [];
  for (const dep of deps) {
    if (!dep || typeof dep !== 'object') {
      continue;
    }
    names.push(...Object.keys(dep as Record<string, unknown>));
  }
  return names;
}

export async function detectExternalSystems(repoPath: string): Promise<ExternalSystem[]> {
  const packageJsonPaths = await findPackageJsonPaths(repoPath);
  const detected = new Map<string, ExternalSystem>();

  for (const pkgPath of packageJsonPaths) {
    try {
      const raw = await fs.readFile(pkgPath, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const deps = new Set(collectDependencyNames(parsed));
      for (const system of EXTERNAL_SYSTEM_CATALOG) {
        if (system.packages.some((pkg) => deps.has(pkg))) {
          detected.set(system.id, system);
        }
      }
    } catch {
      continue;
    }
  }

  return Array.from(detected.values()).sort((a, b) => a.id.localeCompare(b.id));
}

function extractPackageName(specifier: string): string {
  if (specifier.startsWith('@')) {
    const parts = specifier.split('/');
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier;
  }
  const idx = specifier.indexOf('/');
  return idx === -1 ? specifier : specifier.slice(0, idx);
}

function extractExternalSpecifiers(source: string): string[] {
  const specifiers: string[] = [];
  const regex = /(?:from\s+['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]\s*\)|import\(\s*['"]([^'"]+)['"]\s*\))/g;
  let match: RegExpExecArray | null = null;
  while ((match = regex.exec(source)) !== null) {
    const specifier = match[1] ?? match[2] ?? match[3];
    if (!specifier || specifier.startsWith('.') || specifier.startsWith('/')) {
      continue;
    }
    specifiers.push(specifier);
  }
  return specifiers;
}

async function mapWithConcurrency<T, U>(items: T[], concurrency: number, fn: (item: T) => Promise<U>): Promise<U[]> {
  if (items.length === 0) {
    return [];
  }

  const max = Math.max(1, Math.min(concurrency, items.length));
  const results: U[] = new Array(items.length);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    for (;;) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) {
        return;
      }
      results[index] = await fn(items[index] as T);
    }
  }

  await Promise.all(Array.from({ length: max }, () => worker()));
  return results;
}

export async function mapExternalImports(
  repoPath: string,
  inventory: ExplorerIndex,
  externalSystems: ExternalSystem[],
): Promise<Map<string, string[]>> {
  const fileIds = Object.values(inventory.nodes)
    .filter((node) => node.type === 'file')
    .map((node) => node.id);

  if (fileIds.length === 0 || externalSystems.length === 0) {
    return new Map();
  }

  const packageToExternal = new Map<string, string>();
  for (const system of externalSystems) {
    for (const pkg of system.packages) {
      packageToExternal.set(pkg, system.id);
    }
  }

  const concurrency = Math.max(1, Math.min(os.cpus().length, 8));
  const results = await mapWithConcurrency(fileIds, concurrency, async (fileId) => {
    const absPath = path.join(repoPath, fileId.split('/').join(path.sep));
    try {
      const content = await fs.readFile(absPath, 'utf8');
      const specifiers = extractExternalSpecifiers(content);
      const externalIds = new Set<string>();
      for (const specifier of specifiers) {
        const pkgName = extractPackageName(specifier);
        const externalId = packageToExternal.get(pkgName);
        if (externalId) {
          externalIds.add(externalId);
        }
      }
      return { fileId, externalIds: Array.from(externalIds) };
    } catch {
      return { fileId, externalIds: [] };
    }
  });

  const map = new Map<string, string[]>();
  for (const result of results) {
    if (result.externalIds.length > 0) {
      map.set(result.fileId, result.externalIds);
    }
  }

  return map;
}

export function selectGroupCandidates(
  inventory: ExplorerIndex,
  graph: CodeGraph,
  options: GroupCandidateOptions = {},
): GroupCandidate[] {
  const maxCandidates = options.maxCandidates ?? 200;
  const maxEntrypoints = options.maxEntrypoints ?? 40;
  const maxHighDegreeFiles = options.maxHighDegreeFiles ?? 40;

  const { inByFile, outByFile } = computeImportDegrees(graph);
  const memo = new Map<string, string[]>();

  const candidates = new Map<string, GroupCandidate>();
  const addCandidate = (id: string, signal: string): void => {
    const node = inventory.nodes[id];
    if (!node || (node.type !== 'directory' && node.type !== 'file')) {
      return;
    }

    const existing = candidates.get(id);
    if (existing) {
      if (!existing.signals.includes(signal)) {
        existing.signals.push(signal);
      }
      return;
    }

    if (node.type === 'file') {
      candidates.set(id, {
        id,
        name: node.name,
        path: node.id,
        type: 'file',
        signals: [signal],
        import_in: inByFile.get(id) ?? 0,
        import_out: outByFile.get(id) ?? 0,
        file_count: 1,
      });
      return;
    }

    const files = collectDescendantFiles(inventory, id, memo);
    let importIn = 0;
    let importOut = 0;
    for (const fileId of files) {
      importIn += inByFile.get(fileId) ?? 0;
      importOut += outByFile.get(fileId) ?? 0;
    }

    candidates.set(id, {
      id,
      name: node.name,
      path: node.id,
      type: 'directory',
      signals: [signal],
      import_in: importIn,
      import_out: importOut,
      file_count: files.length,
    });
  };

  const rootDirIds = inventory.root_ids.filter((id) => inventory.nodes[id]?.type === 'directory');
  const structuralRootIds = rootDirIds.filter((id) => STRUCTURAL_ROOTS.includes(id));
  const baseRoots = structuralRootIds.length > 0 ? structuralRootIds : rootDirIds;

  for (const rootId of baseRoots) {
    const children = inventory.nodes[rootId]?.children ?? [];
    const childDirs = children.filter((id) => inventory.nodes[id]?.type === 'directory');
    if (childDirs.length === 0) {
      addCandidate(rootId, 'root_dir');
      continue;
    }
    for (const childId of childDirs) {
      addCandidate(childId, rootId === 'packages' || rootId === 'apps' ? 'package' : 'root_child');
    }
  }

  const entrypointCandidates = Object.values(inventory.nodes)
    .filter((node) => node.type === 'file')
    .filter((node) => isEntrypointPath(node.id))
    .sort((a, b) => {
      const aDegree = (inByFile.get(a.id) ?? 0) + (outByFile.get(a.id) ?? 0);
      const bDegree = (inByFile.get(b.id) ?? 0) + (outByFile.get(b.id) ?? 0);
      if (aDegree !== bDegree) {
        return bDegree - aDegree;
      }
      return a.id.localeCompare(b.id);
    })
    .slice(0, maxEntrypoints);

  for (const entry of entrypointCandidates) {
    addCandidate(entry.id, 'entrypoint');
  }

  const highDegreeFiles = Object.values(inventory.nodes)
    .filter((node) => node.type === 'file')
    .map((node) => ({
      id: node.id,
      degree: (inByFile.get(node.id) ?? 0) + (outByFile.get(node.id) ?? 0),
    }))
    .sort((a, b) => {
      if (a.degree !== b.degree) {
        return b.degree - a.degree;
      }
      return a.id.localeCompare(b.id);
    })
    .slice(0, maxHighDegreeFiles);

  for (const file of highDegreeFiles) {
    addCandidate(file.id, 'high_degree');
  }

  const ranked = Array.from(candidates.values()).sort((a, b) => {
    const [typeA, degreeA, filesA, entryA, idA] = candidatePriority(a);
    const [typeB, degreeB, filesB, entryB, idB] = candidatePriority(b);

    if (typeA !== typeB) {
      return typeB - typeA;
    }
    if (degreeA !== degreeB) {
      return degreeB - degreeA;
    }
    if (filesA !== filesB) {
      return filesB - filesA;
    }
    if (entryA !== entryB) {
      return entryB - entryA;
    }
    return idA.localeCompare(idB);
  });

  return ranked.slice(0, maxCandidates);
}

export function buildGroupingPrompt(config: GroupingPromptConfig): LlmPrompt {
  const themeMin = config.themeMin ?? 5;
  const themeMax = config.themeMax ?? 12;
  const externalSystems = config.externalSystems ?? [];

  const system = [
    'You are a senior software architect. Produce a grounded subsystem map for a codebase.',
    'Return JSON only. Do not wrap in markdown.',
    '',
    'Output JSON schema:',
    '{',
    '  "root_ids": string[],',
    '  "groups": [',
    '    {',
    '      "id": string,',
    '      "type": "theme" | "component" | "module" | "external",',
    '      "name": string,',
    '      "summary": string | null,',
    '      "description": string | null,',
    '      "children": string[],',
    '      "members": string[]',
    '    }',
    '  ]',
    '}',
    '',
    'Hard rules:',
    '- group ids must be lowercase and stable (use slugs + "/" separators), e.g. "theme/auth".',
    '- root_ids and children must reference group ids in groups.',
    '- members must reference the provided candidate ids only (no invented members).',
    '- prefer 5-12 top-level themes; keep theme count within bounds.',
    '- do not leave top-level themes empty (each should have children).',
    '- minimize overlap: assign members to a single component unless truly shared.',
    '- external systems may only use the provided external list.',
    '- module groups are optional. If used, nest them under a component and prefix ids with "module/".',
  ].join('\n');

  const userPayload = {
    repo: config.repoName,
    theme_bounds: { min: themeMin, max: themeMax },
    external_systems: externalSystems,
    candidates: config.candidates,
  };

  const user = [
    'Group the candidates into a small set of themes and components.',
    'Optionally add module slices under components for deeper drilldown.',
    'Use the candidates list as the only valid membership ids.',
    'Return JSON with the schema described in the system prompt.',
    '',
    JSON.stringify(userPayload, null, 2),
  ].join('\n');

  return { system, user };
}

export async function requestGrouping(
  inventory: ExplorerIndex,
  graph: CodeGraph,
  options: GroupingRequestOptions = {},
): Promise<GroupingRequestResult> {
  const candidates = selectGroupCandidates(inventory, graph, options.candidateOptions);
  const prompt = buildGroupingPrompt({
    repoName: options.repoName ?? inventory.meta.repo_name,
    candidates,
    externalSystems: options.externalSystems,
    themeMin: options.themeMin,
    themeMax: options.themeMax,
  });

  const output = await callLlmObject(prompt, GROUPING_SCHEMA, options.llm);
  const raw = JSON.stringify(output, null, 2);
  return { candidates, prompt, raw };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateGroupNode(group: Record<string, unknown>): { node?: GroupNode; errors: string[] } {
  const errors: string[] = [];
  const allowedKeys = new Set([
    'id',
    'type',
    'name',
    'summary',
    'description',
    'children',
    'members',
  ]);

  for (const key of Object.keys(group)) {
    if (!allowedKeys.has(key)) {
      errors.push(`group has unknown field '${key}'`);
    }
  }

  const id = group.id;
  if (typeof id !== 'string' || id.trim().length === 0) {
    errors.push('group.id must be a non-empty string');
  }

  const type = group.type;
  if (type !== 'theme' && type !== 'component' && type !== 'module' && type !== 'external') {
    errors.push(`group.type must be theme|component|module|external (got ${JSON.stringify(type)})`);
  }

  const name = group.name;
  if (typeof name !== 'string' || name.trim().length === 0) {
    errors.push('group.name must be a non-empty string');
  }

  const summary = group.summary === undefined ? null : group.summary;
  if (summary !== null && typeof summary !== 'string') {
    errors.push('group.summary must be string or null');
  }

  const description = group.description === undefined ? null : group.description;
  if (description !== null && typeof description !== 'string') {
    errors.push('group.description must be string or null');
  }

  const children = group.children;
  if (!Array.isArray(children) || children.some((child) => typeof child !== 'string')) {
    errors.push('group.children must be an array of strings');
  }

  const members = group.members;
  if (!Array.isArray(members) || members.some((member) => typeof member !== 'string')) {
    errors.push('group.members must be an array of strings');
  }

  if (errors.length > 0) {
    return { errors };
  }

  return {
    errors,
    node: {
      id: id as string,
      type: type as GroupType,
      name: name as string,
      summary: summary as string | null,
      description: description as string | null,
      children: (children as string[]).slice(),
      members: (members as string[]).slice(),
    },
  };
}

export function validateGroupingOutput(raw: string, options: GroupingValidationOptions): GroupingValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      ok: false,
      raw,
      attempts: 0,
      errors: [`invalid JSON: ${(err as Error).message}`],
    };
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, raw, attempts: 0, errors: ['root must be a JSON object'] };
  }

  const rootKeys = Object.keys(parsed);
  for (const key of rootKeys) {
    if (key !== 'root_ids' && key !== 'groups') {
      return { ok: false, raw, attempts: 0, errors: [`unknown top-level field '${key}'`] };
    }
  }

  const rootIds = parsed.root_ids;
  if (!Array.isArray(rootIds) || rootIds.some((id) => typeof id !== 'string')) {
    return { ok: false, raw, attempts: 0, errors: ['root_ids must be an array of strings'] };
  }

  const groups = parsed.groups;
  if (!Array.isArray(groups)) {
    return { ok: false, raw, attempts: 0, errors: ['groups must be an array'] };
  }

  const errors: string[] = [];
  const nodes: Record<string, GroupNode> = Object.create(null);
  const seen = new Set<string>();

  for (const group of groups) {
    if (!isPlainObject(group)) {
      errors.push('group entry must be an object');
      continue;
    }

    const { node, errors: nodeErrors } = validateGroupNode(group);
    if (!node) {
      errors.push(...nodeErrors.map((msg) => `group ${JSON.stringify(group.id)}: ${msg}`));
      continue;
    }

    if (seen.has(node.id)) {
      errors.push(`duplicate group id '${node.id}'`);
      continue;
    }
    seen.add(node.id);
    nodes[node.id] = node;
  }

  if (rootIds.length === 0) {
    errors.push('root_ids must not be empty');
  }

  const rootSet = new Set(rootIds as string[]);
  for (const rootId of rootSet) {
    if (!nodes[rootId]) {
      errors.push(`root_ids references unknown group '${rootId}'`);
    }
  }

  for (const node of Object.values(nodes)) {
    for (const childId of node.children) {
      if (!nodes[childId]) {
        errors.push(`group '${node.id}' has unknown child '${childId}'`);
      }
      if (childId === node.id) {
        errors.push(`group '${node.id}' cannot include itself as a child`);
      }
    }

    if (node.type === 'external' && node.members.length > 0) {
      errors.push(`external group '${node.id}' must not include members`);
    }

    for (const memberId of node.members) {
      if (!options.candidateIds.has(memberId)) {
        errors.push(`group '${node.id}' references unknown member '${memberId}'`);
      }
    }
  }

  for (const rootId of rootSet) {
    const node = nodes[rootId];
    if (!node) {
      continue;
    }
    if (node.type !== 'theme' && node.type !== 'external') {
      errors.push(`root group '${rootId}' must be type theme or external`);
    }
    if (node.type !== 'external' && node.children.length === 0 && node.members.length === 0) {
      errors.push(`root group '${rootId}' must have children or members`);
    }
  }

  if (options.themeMin !== undefined || options.themeMax !== undefined) {
    const themeCount = rootIds.filter((id) => nodes[id]?.type === 'theme').length;
    const min = options.themeMin ?? 0;
    const max = options.themeMax ?? Number.POSITIVE_INFINITY;
    if (themeCount < min || themeCount > max) {
      errors.push(`theme count ${themeCount} outside bounds (${min}-${max})`);
    }
  }

  if (errors.length > 0) {
    return { ok: false, raw, attempts: 0, errors };
  }

  return {
    ok: true,
    raw,
    attempts: 0,
    index: {
      root_ids: rootIds as string[],
      nodes,
      edges: [],
    },
  };
}

export function buildGroupingRepairPrompt(config: GroupingRepairPromptConfig): LlmPrompt {
  const themeMin = config.themeMin ?? 5;
  const themeMax = config.themeMax ?? 12;
  const externalSystems = config.externalSystems ?? [];

  const system = [
    'You are repairing invalid JSON output for codebase grouping.',
    'Return JSON only. Do not wrap in markdown.',
    'Preserve existing group ids when possible; fix only what is required.',
  ].join('\n');

  const user = [
    'Fix the JSON to satisfy the schema and constraints.',
    '',
    'Errors:',
    ...config.errors.map((err) => `- ${err}`),
    '',
    'Theme bounds:',
    JSON.stringify({ min: themeMin, max: themeMax }),
    '',
    'External systems:',
    JSON.stringify(externalSystems),
    '',
    'Candidates:',
    JSON.stringify(config.candidates, null, 2),
    '',
    'Previous output:',
    config.previousOutput,
  ].join('\n');

  return { system, user };
}

export async function validateAndRepairGrouping(
  raw: string,
  options: GroupingRepairOptions,
): Promise<GroupingValidationResult> {
  const candidateIds = options.candidateIds;
  const themeMin = options.themeMin;
  const themeMax = options.themeMax;
  const maxRetries = options.maxRetries ?? 2;

  let currentRaw = raw;
  let attempt = 0;

  for (;;) {
    const validation = validateGroupingOutput(currentRaw, { candidateIds, themeMin, themeMax });
    if (validation.ok) {
      return { ...validation, attempts: attempt };
    }

    if (attempt >= maxRetries) {
      return { ok: false, raw: currentRaw, attempts: attempt, errors: validation.errors };
    }

    const prompt = buildGroupingRepairPrompt({
      candidates: options.candidates,
      previousOutput: currentRaw,
      errors: validation.errors,
      themeMin,
      themeMax,
      externalSystems: options.externalSystems,
    });

    const output = await callLlmObject(prompt, GROUPING_SCHEMA, options.llm);
    currentRaw = JSON.stringify(output, null, 2);
    attempt += 1;
  }
}

export function projectGroupMemberships(
  groups: GroupIndex,
  inventory: ExplorerIndex,
  options: MembershipProjectionOptions = {},
): MembershipProjection {
  const memo = new Map<string, string[]>();
  const allGroupIds = Object.keys(groups.nodes);
  let groupOrder = allGroupIds;

  if (options.ownerTypes && options.ownerTypes.length > 0) {
    const ownerTypes = options.ownerTypes;
    const ownerTypeSet = new Set(ownerTypes);
    const ownerRank = new Map(ownerTypes.map((type, index) => [type, index]));
    groupOrder = allGroupIds.filter((groupId) => ownerTypeSet.has(groups.nodes[groupId]?.type));
    if (groupOrder.length === 0) {
      groupOrder = allGroupIds;
    } else {
      groupOrder.sort((a, b) => {
        const typeA = groups.nodes[a]?.type;
        const typeB = groups.nodes[b]?.type;
        const rankA = typeA ? (ownerRank.get(typeA) ?? 999) : 999;
        const rankB = typeB ? (ownerRank.get(typeB) ?? 999) : 999;
        if (rankA !== rankB) {
          return rankA - rankB;
        }
        return a.localeCompare(b);
      });
    }
  }

  const explicitGroupsByFile = new Map<string, string[]>();
  const expandedByGroup = new Map<string, string[]>();

  for (const groupId of groupOrder) {
    const group = groups.nodes[groupId];
    const expanded = new Set<string>();

    for (const memberId of group.members) {
      const node = inventory.nodes[memberId];
      if (!node) {
        continue;
      }

      if (node.type === 'file') {
        expanded.add(memberId);
        const list = explicitGroupsByFile.get(memberId) ?? [];
        list.push(groupId);
        explicitGroupsByFile.set(memberId, list);
        continue;
      }

      if (node.type === 'directory') {
        for (const fileId of collectDescendantFiles(inventory, memberId, memo)) {
          expanded.add(fileId);
        }
      }
    }

    expandedByGroup.set(groupId, Array.from(expanded));
  }

  const groupsByFile = new Map<string, string[]>();
  for (const groupId of groupOrder) {
    const expanded = expandedByGroup.get(groupId) ?? [];
    for (const fileId of expanded) {
      const list = groupsByFile.get(fileId) ?? [];
      list.push(groupId);
      groupsByFile.set(fileId, list);
    }
  }

  const fileOwners = new Map<string, string>();
  const primarySets = new Map<string, Set<string>>();
  const sharedSets = new Map<string, Set<string>>();

  const ensureSet = (map: Map<string, Set<string>>, key: string): Set<string> => {
    const existing = map.get(key);
    if (existing) {
      return existing;
    }
    const next = new Set<string>();
    map.set(key, next);
    return next;
  };

  for (const [fileId, groupIds] of groupsByFile.entries()) {
    const explicitGroups = explicitGroupsByFile.get(fileId);
    if (explicitGroups && explicitGroups.length > 0) {
      const primary = explicitGroups[0];
      fileOwners.set(fileId, primary);
      ensureSet(primarySets, primary).add(fileId);
      for (const sharedGroup of explicitGroups.slice(1)) {
        ensureSet(sharedSets, sharedGroup).add(fileId);
      }
      continue;
    }

    const primary = groupIds[0];
    if (!primary) {
      continue;
    }
    fileOwners.set(fileId, primary);
    ensureSet(primarySets, primary).add(fileId);
  }

  const toRecord = (map: Map<string, Set<string>>): Record<string, string[]> => {
    const out: Record<string, string[]> = Object.create(null);
    for (const [key, set] of map.entries()) {
      out[key] = Array.from(set).sort((a, b) => a.localeCompare(b));
    }
    return out;
  };

  return {
    fileOwners,
    primaryMembers: toRecord(primarySets),
    sharedMembers: toRecord(sharedSets),
  };
}

export function aggregateGroupEdges(
  graph: CodeGraph,
  fileOwners: Map<string, string>,
  options: GroupEdgeAggregationOptions = {},
): GroupEdge[] {
  const sampleLimit = options.sampleLimit ?? 5;
  const byKey = new Map<string, GroupEdge>();

  for (const edge of graph.edges) {
    if (edge.type !== 'imports') {
      continue;
    }

    const fromGroup = fileOwners.get(edge.from);
    const toGroup = fileOwners.get(edge.to);
    if (!fromGroup || !toGroup || fromGroup === toGroup) {
      continue;
    }

    const key = `${fromGroup}=>${toGroup}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, {
        from: fromGroup,
        to: toGroup,
        type: 'imports',
        weight: 1,
        sample_paths: [`${edge.from} -> ${edge.to}`],
      });
      continue;
    }

    existing.weight += 1;
    if (existing.sample_paths && existing.sample_paths.length < sampleLimit) {
      existing.sample_paths.push(`${edge.from} -> ${edge.to}`);
    }
  }

  return Array.from(byKey.values()).sort((a, b) => {
    if (a.from !== b.from) {
      return a.from.localeCompare(b.from);
    }
    if (a.weight !== b.weight) {
      return b.weight - a.weight;
    }
    return a.to.localeCompare(b.to);
  });
}

export function aggregateExternalEdges(
  fileOwners: Map<string, string>,
  externalImports: Map<string, string[]>,
  allowedExternalGroupIds: Set<string>,
  options: GroupEdgeAggregationOptions = {},
): GroupEdge[] {
  const sampleLimit = options.sampleLimit ?? 5;
  const byKey = new Map<string, GroupEdge>();

  for (const [fileId, externalIds] of externalImports.entries()) {
    const fromGroup = fileOwners.get(fileId);
    if (!fromGroup) {
      continue;
    }

    for (const externalId of externalIds) {
      const toGroup = `external/${externalId}`;
      if (!allowedExternalGroupIds.has(toGroup)) {
        continue;
      }

      const key = `${fromGroup}=>${toGroup}`;
      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, {
          from: fromGroup,
          to: toGroup,
          type: 'uses_external',
          weight: 1,
          sample_paths: [`${fileId} -> ${externalId}`],
        });
        continue;
      }

      existing.weight += 1;
      if (existing.sample_paths && existing.sample_paths.length < sampleLimit) {
        existing.sample_paths.push(`${fileId} -> ${externalId}`);
      }
    }
  }

  return Array.from(byKey.values()).sort((a, b) => {
    if (a.from !== b.from) {
      return a.from.localeCompare(b.from);
    }
    if (a.weight !== b.weight) {
      return b.weight - a.weight;
    }
    return a.to.localeCompare(b.to);
  });
}

export function filterGroupEdges(
  edges: GroupEdge[],
  options: GroupEdgeFilterOptions = {},
): GroupEdge[] {
  const minWeight = options.minWeight ?? 1;
  const maxOutgoing = options.maxOutgoing ?? 0;

  let filtered = edges.filter((edge) => edge.weight >= minWeight);
  if (maxOutgoing <= 0) {
    return filtered;
  }

  const byFrom = new Map<string, GroupEdge[]>();
  for (const edge of filtered) {
    const list = byFrom.get(edge.from) ?? [];
    list.push(edge);
    byFrom.set(edge.from, list);
  }

  const kept: GroupEdge[] = [];
  for (const [from, list] of byFrom.entries()) {
    list.sort((a, b) => {
      if (a.weight !== b.weight) {
        return b.weight - a.weight;
      }
      return a.to.localeCompare(b.to);
    });
    kept.push(...list.slice(0, maxOutgoing));
  }

  filtered = kept.sort((a, b) => {
    if (a.from !== b.from) {
      return a.from.localeCompare(b.from);
    }
    if (a.weight !== b.weight) {
      return b.weight - a.weight;
    }
    return a.to.localeCompare(b.to);
  });

  return filtered;
}
function splitSegments(value: string): string[] {
  return value.split('/').filter((segment) => segment.length > 0);
}

function commonPrefix(segmentsList: string[][]): string[] {
  if (segmentsList.length === 0) {
    return [];
  }
  let prefix = segmentsList[0]?.slice() ?? [];
  for (const segments of segmentsList.slice(1)) {
    let i = 0;
    while (i < prefix.length && i < segments.length && prefix[i] === segments[i]) {
      i += 1;
    }
    prefix = prefix.slice(0, i);
    if (prefix.length === 0) {
      break;
    }
  }
  return prefix;
}

function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return slug.length > 0 ? slug : 'misc';
}

function titleize(value: string): string {
  return value
    .replace(/[-_]+/g, ' ')
    .trim()
    .split(/\s+/)
    .map((part) => (part.length > 0 ? part[0]?.toUpperCase() + part.slice(1) : part))
    .join(' ');
}

function ensureUniqueModuleId(baseId: string, nodes: Record<string, GroupNode>): string {
  if (!nodes[baseId]) {
    return baseId;
  }
  let i = 2;
  while (nodes[`${baseId}-${i}`]) {
    i += 1;
  }
  return `${baseId}-${i}`;
}

export function addModuleSlices(
  groups: GroupIndex,
  inventory: ExplorerIndex,
  options: ModuleSliceOptions = {},
): GroupIndex {
  const minMembers = options.minMembers ?? 2;
  const maxModules = options.maxModules ?? 6;

  for (const group of Object.values(groups.nodes)) {
    if (group.type !== 'component') {
      continue;
    }
    if (group.children.length > 0 || group.members.length < minMembers) {
      continue;
    }

    const memberSegments: Array<{ id: string; segments: string[] }> = [];
    for (const memberId of group.members) {
      const node = inventory.nodes[memberId];
      if (!node) {
        continue;
      }
      const basePath = node.type === 'file' ? node.parent ?? memberId : node.id;
      memberSegments.push({ id: memberId, segments: splitSegments(basePath) });
    }

    if (memberSegments.length < minMembers) {
      continue;
    }

    const prefix = commonPrefix(memberSegments.map((entry) => entry.segments));
    const grouped = new Map<string, string[]>();
    for (const entry of memberSegments) {
      const relative = entry.segments.slice(prefix.length);
      const key = relative[0] ?? entry.segments[entry.segments.length - 1] ?? 'misc';
      const list = grouped.get(key) ?? [];
      list.push(entry.id);
      grouped.set(key, list);
    }

    if (grouped.size <= 1) {
      continue;
    }

    const entries = Array.from(grouped.entries()).sort((a, b) => {
      if (a[1].length !== b[1].length) {
        return b[1].length - a[1].length;
      }
      return a[0].localeCompare(b[0]);
    });

    let kept = entries;
    if (entries.length > maxModules) {
      const head = entries.slice(0, Math.max(1, maxModules - 1));
      const tail = entries.slice(head.length);
      const miscMembers = tail.flatMap(([, members]) => members);
      kept = miscMembers.length > 0 ? head.concat([['misc', miscMembers]]) : head;
    }

    const componentSlug = group.id.startsWith('component/')
      ? group.id.slice('component/'.length)
      : group.id;
    const moduleIds: string[] = [];

    for (const [key, members] of kept) {
      const slug = slugify(key);
      const baseId = `module/${componentSlug}/${slug}`;
      const moduleId = ensureUniqueModuleId(baseId, groups.nodes);
      moduleIds.push(moduleId);
      groups.nodes[moduleId] = {
        id: moduleId,
        type: 'module',
        name: key === 'misc' ? 'Misc' : titleize(key),
        summary: null,
        description: null,
        children: [],
        members: members.slice(),
      };
    }

    group.children = moduleIds;
  }

  return groups;
}
