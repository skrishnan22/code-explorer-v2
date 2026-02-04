---
title: Static Analysis Indexing Design
type: design
date: 2026-02-03
topic: codebase-explorer
tags: [indexing, static-analysis, tree-sitter, ast, llm, llm-grouping, codemap, graph, navigation]
status: draft
---

# Static Analysis Indexing Design

## Executive Summary

This document describes a hybrid indexing approach that combines **static code analysis** (tree-sitter AST parsing) with **LLM-driven semantic grouping** to produce a codemap-style UI (like the screenshot) that supports multi-resolution navigation:

- **Airplane view**: a small set of high-level subsystems (Frontend, Auth, Infra, etc.) with dependency arrows
- **Bird's-eye view**: zoom into one subsystem to see its subcomponents/modules and their relationships
- **Lighthouse view**: click a component to see technical details (entrypoints, key files/symbols, dependencies, and on-demand explanations)

**Goal**: Given a codebase, generate a grounded architecture map + drilldown to exact source ranges, with **no LLM calls during navigation** (LLM runs during indexing and on explicit "Explain").

---

## Execution Checklist (Work Plan)

- [x] Confirm MVP scope: Node/TypeScript CLI, Phase 1 only, TS/TSX/JS/JSX, relative imports only
- [x] Add execution checklist section
- [x] Scaffold Node/TypeScript project (package.json, tsconfig, build/test scripts, CLI entrypoint)
- [x] Implement file discovery (respect .gitignore, exclude patterns, language detection, max file size) + tests
- [x] Implement tree-sitter parsing for TS/JS (imports + entities + ranges) + tests
- [x] Build CodeGraph (nodes + contains/import edges; best-effort relative import resolution)
- [x] Build ExplorerIndex tree view (children/parent/levels/is_expandable)
- [x] Implement storage + cache invalidation (.code-explorer/index.json, git commit staleness, --force)
- [x] Wire CLI commands (index/status/export) + smoke test on a real repo
- [x] Run full quality pass (tests + typecheck)

### Phase 2: LLM Semantic Grouping (Planned)

- [x] Define Phase 2 types (`GroupNode`, `GroupEdge`, `CodemapIndex.groups`) and tighten storage typing
- [x] Implement candidate selection + stats (packages/top dirs/entrypoints; import in/out degree)
- [x] Write grouping prompt contract + prompt builder (IDs must reference inventory; target 5-12 themes)
- [x] Implement strict validation of LLM JSON output (no invented members; roots/children defined; bounds)
- [x] Implement a repair loop prompt on validation failure (bounded retries)
- [x] Deterministically aggregate file-level imports into group-level edges (weights + evidence)
- [x] Implement edge filtering (threshold/top-K per group) to reduce spaghetti
- [x] Implement membership projection rules (primary owner; optional explicit "shared" tagging)
- [x] Optional: detect external systems and allow `external/*` nodes + `uses_external` edges
- [x] Wire CLI command: `code-explorer group <repo_path>` (reads inventory index, writes grouped index)
- [x] Add unit tests for validation/repair/aggregation and an end-to-end CLI smoke test

### Phase 3: Explanatory Drilldowns (Planned)

- [ ] Add component dossier generator (static facts + LLM synthesis, no code view)
- [ ] Add module slices per component (deterministic clustering + optional LLM labels)
- [ ] Add entrypoint detection (routes/CLI/jobs) and flow graph derivation
- [ ] Add file briefs (exports, responsibilities, callers/dependents) for deep drilldown
- [ ] Update UI to drill into dossiers/flows instead of rendering raw code

---

## Problem Statement

### Current Pain Points

1. **LLM-on-demand breaks flow**: 5-15 second waits per level kill the exploration experience
2. **Structure is re-discovered each time**: LLM "figures out" the same directory structure repeatedly
3. **No grounding in actual code**: LLM can hallucinate modules that don't exist
4. **Expensive**: Every navigation action costs tokens

### Core Insight

**The inventory is static; the mental model is not.** Files, directories, and import edges exist in the repo and can be extracted deterministically. But grouping those into meaningful subsystems ("Auth", "Infrastructure", "Payments") is contextual and often not aligned with the filesystem. We use an LLM to _partition and label_ the grounded inventory, while keeping truthy structure (nodes/edges) sourced from static analysis.

---

## Solution Architecture

### Three-Phase Design

```
┌─────────────────────────────────────────────────────────────────────────────┐
│  PHASE 1: GROUNDED INVENTORY (fast, no LLM)                                 │
│                                                                             │
│  Input: Codebase                                                            │
│     ↓                                                                       │
│  1. File Discovery (respect .gitignore, detect languages)                   │
│     ↓                                                                       │
│  2. AST Parsing (tree-sitter per file)                                      │
│     → Extract: functions, classes, methods, types                           │
│     → Capture: signatures, docstrings, line ranges                          │
│     ↓                                                                       │
│  3. Graph Construction                                                      │
│     → Nodes: directories, files, classes, functions, methods                │
│     → Edges: contains, imports (from AST import statements)                 │
│     ↓                                                                       │
│  4. Structural Views                                                        │
│     → Outline tree: directory → file → symbol                                │
│     → Import graph: file → file/module specifier                             │
│     ↓                                                                       │
│  Output: Inventory Index (JSON)                                             │
│     → Ground truth nodes + edges (no semantic grouping yet)                 │
│                                                                             │
│  Time: seconds (even for large repos)                                       │
└─────────────────────────────────────────────────────────────────────────────┘
                                     ↓
┌─────────────────────────────────────────────────────────────────────────────┐
│  PHASE 2: LLM SEMANTIC GROUPING (batch, validated)                          │
│                                                                             │
│  Input: Inventory Index                                                     │
│     ↓                                                                       │
│  1. Candidate selection (bounded)                                           │
│     → Pick groupable units (packages/dirs, key modules, entrypoints)        │
│     ↓                                                                       │
│  2. LLM partitions inventory into a hierarchy                               │
│     → Themes → Components → Modules (IDs must reference existing nodes)     │
│     → Optional: place detected external systems into the map                │
│     ↓                                                                       │
│  3. Build map edges deterministically                                       │
│     → Aggregate underlying import edges into group-to-group edges           │
│     → Weight edges by count/strength to reduce noise                         │
│     ↓                                                                       │
│  Output: Codemap Index                                                     │
│     → Group hierarchy + memberships + aggregated edges                       │
│                                                                             │
│  Time: model-dependent (can run during indexing; map view appears when done)│
└─────────────────────────────────────────────────────────────────────────────┘
                                     ↓
┌─────────────────────────────────────────────────────────────────────────────┐
│  PHASE 3: LLM ENRICHMENT (optional, async)                                  │
│                                                                             │
│  Input: Codemap Index + Inventory Index                                      │
│     ↓                                                                       │
│  1. Summaries for themes/components (high leverage)                          │
│  2. On-demand deep dives ("Explain") for selected nodes                      │
│     → Lighthouse view narrative: what/why/how + key links                     │
│                                                                             │
│  Output: Same index + summary/explanation fields populated                   │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Why This Works

| Aspect           | Static-only                  | LLM-only              | Hybrid (this design)                                   |
| ---------------- | ---------------------------- | --------------------- | ------------------------------------------------------ |
| Grouping quality | Weak (filesystem/clustering) | Strong but ungrounded | Strong and grounded (LLM groups known nodes only)      |
| Navigation speed | Instant                      | Slow (seconds/level)  | Instant navigation after indexing                      |
| Correctness      | High for "what exists"       | Can hallucinate       | High for nodes/edges; LLM adds labels/memberships only |
| Cost             | Free                         | $$ per navigation     | $$ one-time indexing + optional deep dives             |
| Staleness        | Always fresh                 | N/A                   | Re-index and re-group on demand                        |

---

## Codemap UI (Airplane → Bird → Lighthouse)

This system is designed to power a map UI with progressive disclosure:

1. **Airplane view (themes)**
   - Show ~5-12 theme boxes ("Frontend", "Infrastructure", "Auth")
   - Render aggregated dependency arrows between themes
   - Each theme lists a handful of top components inside (optional)

2. **Bird's-eye view (theme drill-in)**
   - Clicking a theme expands it into its components/modules
   - Arrows now show relationships within the theme and to other themes

3. **Lighthouse view (component details)**
   - Detail panel shows:
     - entrypoints (routes/CLI/jobs when detectable)
     - key files/symbols (with line ranges)
     - dependencies + dependents (from grounded edges)
     - optional LLM explanation (explicit action)

External systems are supported as nodes (Okta, Postgres, Redis) when detectable, but are not required for MVP.

---

## Data Model

### Core Types

```typescript
// ═══════════════════════════════════════════════════════════════════════════
// PARSED FILE (output of tree-sitter)
// ═══════════════════════════════════════════════════════════════════════════

interface ParsedFile {
  path: string; // "src/agent/memory.ts"
  language: Language; // "typescript"
  entities: Entity[]; // functions, classes, methods in this file
  imports: Import[]; // what this file imports
  exports: Export[]; // what this file exports
}

interface Entity {
  type: EntityType; // 'function' | 'class' | 'method' | 'type' | 'const'
  name: string; // "MemoryManager"
  signature: string; // "class MemoryManager implements IMemory"
  docstring: string | null; // extracted JSDoc/docstring if present
  line_start: number; // 10
  line_end: number; // 85
  parent: string | null; // for methods: containing class name
  children: string[]; // for classes: method names
  visibility: Visibility; // 'public' | 'private' | 'protected' | null
}

interface Import {
  from: string; // "./utils" or "lodash"
  symbols: string[]; // ["debounce", "throttle"]
  is_external: boolean; // true for node_modules
  is_type_only: boolean; // for TS "import type"
}

interface Export {
  name: string; // "MemoryManager"
  type: EntityType;
  is_default: boolean;
}

type Language =
  | 'typescript'
  | 'javascript'
  | 'tsx'
  | 'jsx'
  | 'python'
  | 'rust'
  | 'go'
  | 'java'
  | 'ruby'
  | 'c'
  | 'cpp'
  | 'unknown';

type EntityType = 'function' | 'class' | 'method' | 'type' | 'interface' | 'const' | 'enum';
type Visibility = 'public' | 'private' | 'protected' | null;

// ═══════════════════════════════════════════════════════════════════════════
// CODE GRAPH (relationships between entities)
// ═══════════════════════════════════════════════════════════════════════════

interface CodeGraph {
  // Persisted as JSON, so use plain objects (not Map).
  nodes: Record<string, GraphNode>; // keyed by node id
  edges: GraphEdge[];
}

interface GraphNode {
  id: string; // "src/agent/memory.ts::MemoryManager"
  type: NodeType;
  name: string; // "MemoryManager"
  path: string; // "src/agent/memory.ts"
  signature: string | null;
  docstring: string | null;
  line_range: [number, number] | null;
}

type NodeType = 'directory' | 'file' | 'class' | 'function' | 'method' | 'type';

interface GraphEdge {
  from: string; // source node id
  to: string; // target node id
  type: EdgeType;
}

type EdgeType =
  | 'contains' // directory contains file, file contains class
  | 'imports' // file imports from file
  | 'calls' // function calls function (future: needs call graph analysis)
  | 'extends' // class extends class
  | 'implements'; // class implements interface

// ═══════════════════════════════════════════════════════════════════════════
// EXPLORER INDEX (what the UI consumes)
// ═══════════════════════════════════════════════════════════════════════════

interface ExplorerIndex {
  meta: IndexMetadata;
  // Persisted as JSON, so use plain objects (not Map).
  nodes: Record<string, ExplorerNode>;
  root_ids: string[]; // top-level node ids
}

interface IndexMetadata {
  repo_path: string;
  repo_name: string;
  indexed_at: string; // ISO timestamp
  git_commit: string | null;
  file_count: number;
  entity_count: number;
  index_version: string; // for cache invalidation
}

interface ExplorerNode {
  id: string;
  type: NodeType;
  name: string;
  level: number; // computed depth in tree (1-5+)

  // Display
  signature: string | null; // for functions/classes
  docstring: string | null; // extracted from code
  summary: string | null; // LLM-generated (populated async)

  // Navigation
  children: string[]; // child node ids
  parent: string | null; // parent node id

  // Code reference (for viewing source)
  file_path: string | null;
  line_range: [number, number] | null;

  // State
  has_summary: boolean; // whether LLM summary has been generated
  is_expandable: boolean; // has children that can be drilled into
}

// ═══════════════════════════════════════════════════════════════════════════
// CODEMAP GROUPING (LLM output + deterministic aggregation)
// ═══════════════════════════════════════════════════════════════════════════

type GroupType = 'theme' | 'component' | 'module' | 'external';

interface GroupNode {
  id: string; // stable id, e.g. "theme/auth" or "external/postgres"
  type: GroupType;
  name: string; // label shown in the map

  // LLM-authored text. Optional for MVP.
  summary: string | null;
  description: string | null;

  // Hierarchy
  children: string[]; // child group ids

  // Membership
  // IDs must reference existing inventory nodes (directories/files/symbols).
  // Membership is typically non-overlapping for clarity; overlap is allowed only when explicitly marked.
  members: string[];
}

type GroupEdgeType = 'imports' | 'uses_external';

interface GroupEdge {
  from: string; // group id
  to: string; // group id
  type: GroupEdgeType;
  weight: number; // aggregated count/strength of underlying edges
  sample_paths?: string[]; // optional evidence (paths of underlying edges)
}

interface CodemapIndex {
  meta: IndexMetadata;

  // Ground truth structure.
  inventory: ExplorerIndex;
  graph: CodeGraph;

  // LLM partitioning + map projection.
  groups: {
    root_ids: string[];
    nodes: Record<string, GroupNode>;
    edges: GroupEdge[];
  };
}
```

### Example Index Structure

For a repo like:

```
src/
  agent/
    index.ts        (exports Agent)
    memory.ts       (MemoryManager class with compact(), store() methods)
    tools.ts        (runTool function)
  utils/
    logger.ts       (Logger class, log function)
```

The index would be:

```json
{
  "meta": {
    "repo_path": "/path/to/repo",
    "repo_name": "my-agent",
    "indexed_at": "2026-02-03T10:00:00Z",
    "git_commit": "abc123",
    "file_count": 4,
    "entity_count": 8,
    "index_version": "1.0"
  },
  "root_ids": ["src"],
  "nodes": {
    "src": {
      "id": "src",
      "type": "directory",
      "name": "src",
      "level": 1,
      "summary": "Core application source code containing the agent system and utilities.",
      "children": ["src/agent", "src/utils"],
      "parent": null,
      "has_summary": true,
      "is_expandable": true
    },
    "src/agent": {
      "id": "src/agent",
      "type": "directory",
      "name": "agent",
      "level": 2,
      "summary": "Agent core implementation. Handles conversation loop, memory management, and tool dispatch.",
      "children": ["src/agent/index.ts", "src/agent/memory.ts", "src/agent/tools.ts"],
      "parent": "src",
      "has_summary": true,
      "is_expandable": true
    },
    "src/agent/memory.ts": {
      "id": "src/agent/memory.ts",
      "type": "file",
      "name": "memory.ts",
      "level": 3,
      "summary": "Memory management for conversation history. Handles persistence and context compaction.",
      "children": ["src/agent/memory.ts::MemoryManager"],
      "parent": "src/agent",
      "file_path": "src/agent/memory.ts",
      "has_summary": true,
      "is_expandable": true
    },
    "src/agent/memory.ts::MemoryManager": {
      "id": "src/agent/memory.ts::MemoryManager",
      "type": "class",
      "name": "MemoryManager",
      "level": 4,
      "signature": "class MemoryManager implements IMemory",
      "docstring": "Manages conversation memory with automatic compaction.",
      "summary": null,
      "children": [
        "src/agent/memory.ts::MemoryManager.compact",
        "src/agent/memory.ts::MemoryManager.store"
      ],
      "parent": "src/agent/memory.ts",
      "file_path": "src/agent/memory.ts",
      "line_range": [10, 85],
      "has_summary": false,
      "is_expandable": true
    },
    "src/agent/memory.ts::MemoryManager.compact": {
      "id": "src/agent/memory.ts::MemoryManager.compact",
      "type": "method",
      "name": "compact",
      "level": 5,
      "signature": "async compact(): Promise<void>",
      "docstring": "Compresses conversation history to fit within token limits.",
      "summary": null,
      "children": [],
      "parent": "src/agent/memory.ts::MemoryManager",
      "file_path": "src/agent/memory.ts",
      "line_range": [45, 60],
      "has_summary": false,
      "is_expandable": false
    }
  }
}
```

---

## Technology Stack

### Required Components

| Component                | Recommended                 | Alternatives                          | Notes                                           |
| ------------------------ | --------------------------- | ------------------------------------- | ----------------------------------------------- |
| **AST Parser**           | tree-sitter                 | TypeScript compiler API, Babel        | tree-sitter is language-agnostic, battle-tested |
| **Tree-sitter bindings** | `tree-sitter` (Node/TS)     | `py-tree-sitter` (Python), Rust crate | Node/TS aligns with this project's stack        |
| **Language grammars**    | `tree-sitter-language-pack` | Individual per-language packages      | Pre-compiled wheels for all languages           |
| **Graph storage**        | JSON file                   | SQLite, NetworkX                      | JSON for simplicity in v1                       |
| **Web UI framework**     | React                       | Svelte, Vue                           | Ecosystem, component availability               |
| **Codemap component**    | React Flow (@xyflow/react)  | D3, Cytoscape                         | Zoom/pan, edges, grouping                       |
| **Outline component**    | React Complex Tree          | MUI X Tree, Primer TreeView           | Optional secondary lens                         |
| **LLM**                  | Claude API                  | OpenAI, local models                  | Any model that follows instructions             |

### Python Dependencies (Indexer, optional)

```toml
[project]
dependencies = [
    "tree-sitter>=0.25.0",
    "tree-sitter-language-pack>=0.1.0",  # or individual: tree-sitter-python, tree-sitter-typescript
    "pydantic>=2.0",                      # for data validation
    "rich>=13.0",                         # for CLI progress
    "anthropic>=0.20.0",                  # for LLM enrichment
]
```

### JavaScript Dependencies (UI)

```json
{
  "dependencies": {
    "react": "^18.0.0",
    "@xyflow/react": "^12.0.0",
    "dagre": "^0.8.5",
    "@monaco-editor/react": "^4.0.0",
    "react-complex-tree": "^2.0.0"
  }
}
```

---

## Implementation Plan

### Phase 1: Grounded Inventory Indexer (No LLM)

**Goal**: Extract a grounded inventory (files/symbols) + relationship graph fast enough to run up front.

#### 1.1 File Discovery

```python
# src/indexer/discovery.py

def discover_files(repo_path: Path, config: DiscoveryConfig) -> list[DiscoveredFile]:
    """
    Walk the repo, respect .gitignore, detect languages.

    Config options:
    - exclude_patterns: ["node_modules", "dist", ".git", "__pycache__"]
    - include_extensions: [".ts", ".tsx", ".py", ".rs", ...]
    - max_file_size: 1MB (skip huge generated files)
    """
```

**Output**: List of files with paths and detected languages.

#### 1.2 AST Parsing

```python
# src/indexer/parser.py

def parse_file(file: DiscoveredFile) -> ParsedFile:
    """
    Use tree-sitter to parse a single file.
    Extract entities (functions, classes, methods) with signatures and docstrings.
    """

def extract_entities(tree: Tree, language: Language) -> list[Entity]:
    """
    Language-specific entity extraction using tree-sitter queries.

    Example query for TypeScript functions:
    (function_declaration
      name: (identifier) @name
      parameters: (formal_parameters) @params
      return_type: (type_annotation)? @return_type)
    """
```

**Tree-sitter queries per language**:

| Language      | Key node types                                                                     |
| ------------- | ---------------------------------------------------------------------------------- |
| TypeScript/JS | `function_declaration`, `class_declaration`, `method_definition`, `arrow_function` |
| Python        | `function_definition`, `class_definition`, `decorated_definition`                  |
| Rust          | `function_item`, `impl_item`, `struct_item`, `enum_item`                           |
| Go            | `function_declaration`, `method_declaration`, `type_declaration`                   |

#### 1.3 Graph Construction

```python
# src/indexer/graph.py

def build_graph(parsed_files: list[ParsedFile]) -> CodeGraph:
    """
    1. Create directory nodes from file paths
    2. Create file nodes
    3. Create entity nodes (classes, functions)
    4. Create 'contains' edges (directory→file→class→method)
    5. Create 'imports' edges from import statements

    Notes (v1):
    - Import edges are best-effort; module resolution is language/toolchain-specific.
    - Track edge confidence/state: relative imports are "internal"; bare specifiers may be external or alias-based.
    - The codemap UI can still be valuable with partial resolution by aggregating only confident internal edges.
    """
```

#### 1.4 Tree Building

```python
# src/indexer/tree.py

def build_explorer_tree(graph: CodeGraph) -> ExplorerIndex:
    """
    Convert graph to hierarchical tree structure.

    1. Start from root directories
    2. Compute levels (depth from root)
    3. Determine which nodes are expandable
    4. Apply adaptive depth (collapse shallow trees, expand deep ones)
    """

def compute_adaptive_depth(graph: CodeGraph) -> int:
    """
    Determine appropriate max depth based on codebase size.

    Heuristics:
    - < 10 files: 3 levels
    - 10-100 files: 4 levels
    - 100-1000 files: 5 levels
    - > 1000 files: 6 levels
    """
```

### Phase 2: LLM Semantic Grouping (Codemap)

**Goal**: Turn the grounded inventory into the subsystem hierarchy that powers the map UI.

The LLM is used for **partitioning + labeling**, not for creating truthy edges. The LLM output must be fully validated against the inventory (no invented members).

#### 2.1 Candidate Selection (bounded)

Provide the LLM a bounded list of groupable units. Typical candidates:

- packages/workspaces (monorepos)
- top-level directories under `src/` / `app/` / `lib/`
- "important" files (entrypoints, routers, service registries)

If the repo is large, run grouping per region (e.g., per package) and then run a final top-level merge pass.

#### 2.2 Grouping Prompt Contract (no invented nodes)

Prompt requirements:

- Input includes: a list of candidate IDs with paths, short extracted signatures, and import-degree stats.
- Output must:
  - reference only provided IDs
  - produce a hierarchy (themes → components, with optional module slices)
  - keep top-level theme count small (target 5-12)
  - optionally assign detected external systems from a provided list (do not invent)

Example output shape:

```json
{
  "root_ids": ["theme/frontend", "theme/auth", "theme/infra"],
  "groups": [
    {
      "id": "theme/auth",
      "type": "theme",
      "name": "Auth",
      "description": "Authentication and authorization flows.",
      "children": ["component/auth/providers", "component/auth/session"],
      "members": []
    },
    {
      "id": "component/auth/providers",
      "type": "component",
      "name": "Auth Providers",
      "description": "OAuth/OIDC integrations and provider adapters.",
      "children": [],
      "members": ["src/auth/providers", "src/auth/oauth.ts"]
    }
  ]
}
```

#### 2.6 Module Slices (Optional)

If we want drilldown beyond components without exposing code, generate module slices inside each component.

- Build candidate module sets from component members (directory clusters, entrypoints, high-degree files).
- Allow the LLM to label modules and describe their role using only provided candidates.
- Represent modules as child group nodes (either a new `module` type or nested `component` nodes).
- Validate that module members reference inventory nodes and that modules are non-empty.

#### 2.3 Validation & Repair

Hard validation rules (v1):

- every `members[]` entry must exist in the inventory
- `root_ids` and `children[]` must reference defined groups
- no empty groups at top level
- theme count within bounds (fail fast if it explodes)

If the output fails validation, run a repair prompt that includes the validation error and the previous JSON.

#### 2.4 Deterministic Edge Aggregation

Compute map edges without the LLM:

- for each underlying import edge `fileA -> fileB`, map each file to its nearest owning group
- increment `GroupEdge.weight` for `groupA -> groupB` (skip self-edges)
- filter low-weight edges to reduce spaghetti (threshold or top-K per group)

This makes the visual graph grounded even when labels are imperfect.

#### 2.5 External Systems (Optional)

Detect candidate external systems from manifests/config (package deps, docker/k8s/terraform, env vars). Provide the detected list to the LLM; if used, represent them as `GroupType = 'external'` nodes and compute `uses_external` edges.

### Phase 3: Explanatory Drilldowns (Optional)

**Goal**: Provide explanatory drilldowns without rendering raw code.

Enrichment targets (high leverage):

1. Theme summaries (airplane view)
2. Component dossiers (purpose, key responsibilities, dependencies, key files)
3. Module briefs (how subareas work together inside a component)
4. File briefs (exports, responsibilities, callers/dependents) without code snippets
5. Flow graphs (routes/CLI/jobs -> handlers -> downstream modules)

**Cost control**:

- Summarize only themes/components by default.
- Generate module briefs on demand or when a component is expanded.
- Generate file briefs and flow graphs on demand and cache results.

### Phase 4: Storage & Caching

#### 4.1 Index Storage

```python
# src/indexer/storage.py

def save_index(index: CodemapIndex, output_path: Path):
    """Save codemap index as JSON file."""

def load_index(index_path: Path) -> CodemapIndex:
    """Load codemap index from JSON file."""

def get_index_path(repo_path: Path) -> Path:
    """
    Index location: {repo}/.code-explorer/index.json
    Or global: ~/.code-explorer/indexes/{repo_hash}/index.json
    """
```

#### 4.2 Cache Invalidation

```python
def is_index_stale(index: CodemapIndex, repo_path: Path) -> bool:
    """
    Check if index needs refresh.

    Strategies:
    1. Git commit changed
    2. File modification times changed
    3. Manual force refresh

    For v1: Just check git commit. Full incremental update in v2.
    """
```

### Phase 5: Web UI (Codemap)

#### 5.1 Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│  Browser                                                         │
│  ┌─────────────────────────────────────────────────────────────┐ │
│  │  React App                                                   │ │
│  │  ┌──────────────────────────────┐  ┌──────────────────────┐ │ │
│  │  │ Codemap View (React Flow)    │  │ Detail Panel         │ │ │
│  │  │ - Themes/components boxes    │  │ - Summary            │ │ │
│  │  │ - Edges (deps) + weights     │  │ - Key members        │ │ │
│  │  │ - Zoom/pan + drilldown       │  │ - Deps/dependents    │ │ │
│  │  └──────────────────────────────┘  │ - [View Code]        │ │ │
│  │                                     │ - [Explain]          │ │ │
│  │                                     └──────────────────────┘ │ │
│  └─────────────────────────────────────────────────────────────┘ │
└─────────────────────────────────────────────────────────────────┘
                              ↑
                    HTTP (localhost:3000)
                              ↓
┌─────────────────────────────────────────────────────────────────┐
│  Local Server (Python/Node)                                      │
│  - Serves index.json                                             │
│  - Handles on-demand LLM requests                                │
│  - Reads source files for code view                              │
└─────────────────────────────────────────────────────────────────┘
```

#### 5.2 Key Components

**CodemapView** (using React Flow / @xyflow/react):

- Shows `GroupNode` boxes with nested chips/rows for top members.
- Renders `GroupEdge` connections with weight-based styling.
- Supports drilldown:
  - click theme → focus/expand into components
  - click component → open lighthouse details panel

**Optional OutlineView** (using React Complex Tree):

- A secondary lens for raw inventory navigation (dir/file/symbol tree).
- Useful when the user wants "where is this file" rather than "what subsystem".

**DetailPanel**:

```tsx
interface DetailPanelProps {
  selectedGroup: GroupNode | null;
  selectedInventoryNode: ExplorerNode | null;
  onViewCode: () => void;
  onExplain: () => void;
}

// Shows (lighthouse view):
// - Name + type (theme/component/external)
// - Summary (or "Generating..." or "Click Explain")
// - Key members (files/symbols) with quick links
// - Dependencies + dependents (from grounded edges)
// - Action buttons
```

**CodeViewer** (using Monaco):

```tsx
// Opens when user clicks "View Code"
// Highlights the relevant line range
// Read-only
```

### Phase 6: CLI Interface

```bash
# Index a repository
code-explorer index /path/to/repo
code-explorer index .                    # current directory

# Options
code-explorer index . --no-enrich        # skip LLM summaries
code-explorer index . --force            # re-index even if fresh
code-explorer index . --depth 4          # limit depth

# Start codemap UI
code-explorer map /path/to/repo
code-explorer map .                      # current directory

# Start outline/tree exploration UI (optional)
code-explorer explore /path/to/repo
code-explorer explore .                  # current directory

# Opens browser to localhost:3000

# Other commands
code-explorer status /path/to/repo       # show index info
code-explorer export /path/to/repo       # export index as JSON
```

---

## Integration with Existing System

This design can work alongside or replace the current LLM-based exploration:

### Option A: Replace Interactive LLM Exploration

- Replace per-navigation LLM drilldowns with an indexed pipeline:
  - Phase 1 grounded inventory (static)
  - Phase 2 LLM grouping (one-time during indexing)
- Keep LLM only for:
  - grouping + labeling during indexing
  - explicit "Explain" deep dives
- Navigation becomes instant after indexing (map drilldowns are local)

### Option B: Hybrid Mode

- Use the codemap as the default view.
- Allow an optional "LLM exploration" mode for freeform discovery when grouping is insufficient.
- Treat LLM-discovered edges as hypotheses (not ground truth) unless validated.

### Option C: Progressive Enhancement

- Start with a basic inventory + outline view immediately.
- Run LLM grouping in the background; swap in the airplane view when ready.
- Run summaries/explanations asynchronously and show readiness indicators.

**Recommendation**: Option A for v1 (map-first, no per-nav LLM calls), Option C for v2 (fast initial load).

---

## Open Questions

1. **Import resolution scope (v1)**: Do we resolve only relative imports, or also TS path aliases / index files? (Recommendation: relative-only + best-effort alias support.)

2. **Group overlap**: Do we allow a file/symbol to belong to multiple components (shared modules), or force a primary owner group? (Recommendation: primary owner + explicit "shared" tagging.)

3. **External systems**: What evidence threshold is required to create an external node (dependency name match vs config presence vs usage sites)?

4. **Layout stability**: How stable should node positions be between index runs? (ELK tends to be more stable than naive layouts; caching coordinates is another option.)

5. **Scale strategy**: For very large repos, do we group per-package first and then merge, or run a single global grouping with aggressive candidate pruning?

6. **Call graph / refs precision**: When do we add SCIP to improve symbol-level navigation and accurate callers/callees?

7. **Embedding search**: Add vector search for "find code that does X" over groups/summaries? (Likely v2.)

8. **Watch mode**: Auto-reindex on file changes for local dev? (Likely v2.)

---

## Success Criteria

### Performance

| Metric              | Target                  |
| ------------------- | ----------------------- |
| File discovery      | < 1s for 10k files      |
| AST parsing         | < 10s for 10k files     |
| Index load          | < 100ms                 |
| Codemap render      | < 200ms (typical repos) |
| Navigation response | < 50ms                  |
| LLM grouping        | < 2 min for medium repo |
| LLM enrichment      | < 5 min for medium repo |

### Quality

- Inventory matches actual code (no invented files/directories/symbols)
- Group memberships reference only inventory node IDs (no hallucinated members)
- Map edges are grounded in extracted relationships (imports/usage)
- Theme/component labels are helpful (match developer mental model)
- Navigation feels instant after indexing (no "thinking" during drilldowns)

### Usability

- Airplane → bird → lighthouse flow is clear and fast
- Can reach a concrete file/symbol from airplane view in < 10 clicks
- Search finds relevant themes/components quickly

---

## References

### Research

- [Greptile: Semantic Codebase Search](https://www.greptile.com/blog/semantic-codebase-search) - NL translation before embedding, per-function chunking
- [LanceDB: Building RAG on Codebases](https://lancedb.com/blog/building-rag-on-codebases-part-1/) - Tree-sitter + embeddings approach
- [supermemory: AST-Aware Code Chunking](https://supermemory.ai/blog/building-code-chunk-ast-aware-code-chunking/) - Split-then-merge algorithm

### Tools

- [tree-sitter](https://tree-sitter.github.io/) - Incremental parsing library
- [py-tree-sitter](https://github.com/tree-sitter/py-tree-sitter) - Python bindings
- [React Flow (@xyflow/react)](https://reactflow.dev/) - Graph/codemap visualization
- [React Complex Tree](https://rct.lukasbach.com/) - Accessible outline tree component
- [ELK](https://www.eclipse.org/elk/) - Auto-layout algorithms (via elkjs)
- [SCIP](https://github.com/sourcegraph/scip) - Precise code intelligence protocol

### Existing Brainstorms

- `docs/brainstorms/2026-02-03-codebase-indexing-brainstorm.md` - SCIP, Zoekt, CKG approach
- `docs/plans/2026-02-03-feat-semantic-navigation-indexing-plan.md` - Current LLM-based plan

---

## Appendix: Tree-sitter Query Examples

### TypeScript/JavaScript

```scheme
; Functions
(function_declaration
  name: (identifier) @name
  parameters: (formal_parameters) @params
  return_type: (type_annotation)? @return) @function

; Classes
(class_declaration
  name: (type_identifier) @name
  (class_heritage)? @extends) @class

; Methods
(method_definition
  name: (property_identifier) @name
  parameters: (formal_parameters) @params
  return_type: (type_annotation)? @return) @method

; Arrow functions (named via variable)
(variable_declarator
  name: (identifier) @name
  value: (arrow_function) @function)

; Imports
(import_statement
  source: (string) @source)
```

### Python

```scheme
; Functions
(function_definition
  name: (identifier) @name
  parameters: (parameters) @params
  return_type: (type)? @return) @function

; Classes
(class_definition
  name: (identifier) @name
  superclasses: (argument_list)? @bases) @class

; Methods (inside class)
(class_definition
  body: (block
    (function_definition
      name: (identifier) @name) @method))

; Imports
(import_from_statement
  module_name: (dotted_name) @module)
```

### Rust

```scheme
; Functions
(function_item
  name: (identifier) @name
  parameters: (parameters) @params
  return_type: (type)? @return) @function

; Structs
(struct_item
  name: (type_identifier) @name) @struct

; Impl blocks
(impl_item
  type: (type_identifier) @type
  body: (declaration_list) @body) @impl

; Use statements
(use_declaration
  argument: (scoped_identifier) @path)
```

Revised Tech Stack for TypeScript/Node

┌─────────────────────────────────────────────────────────────────────────┐
│ INDEXER (TypeScript/Node) │
│ │
│ tree-sitter → AST parsing (npm: tree-sitter) │
│ tree-sitter-typescript → TS/JS grammar │
│ tree-sitter-javascript → JS/JSX grammar │
│ │
│ Output: index.json with nodes, edges, groups │
└─────────────────────────────────────────────────────────────────────────┘
↓
┌─────────────────────────────────────────────────────────────────────────┐
│ WEB UI (React + React Flow) │
│ │
│ @xyflow/react → Graph visualization with grouping │
│ dagre / elkjs → Auto-layout algorithms │
│ @monaco-editor/react → Code viewing (optional) │
│ │
│ Features: │
│ - Grouped nodes (Frontend, Auth, Database, etc.) │
│ - Drill down (click group → expand to see contents) │
│ - Edge connections showing imports/dependencies │
│ - Detail panel on node click │
└─────────────────────────────────────────────────────────────────────────┘

The UI Concept (Matching Your Screenshot)

┌─────────────────────────────────────────────────────────────────────────┐
│ Code Explorer - my-project [Search] [⚙] │
├─────────────────────────────────────────────────────────────────────────┤
│ │
│ ┌─────────────┐ ┌─────────────────┐ ┌─────────────┐ │
│ │ src/ │ │ Components │ │ Services │ │
│ │─────────────│ │─────────────────│ │─────────────│ │
│ │ 📁 agent │───────▶│ 🧩 Agent │───────▶│ 🔧 Memory │ │
│ │ 📁 utils │ │ 🧩 Tools │ │ 🔧 Cache │ │
│ │ 📁 types │ │ 🧩 Context │ │ 🔧 LLM │ │
│ └─────────────┘ └─────────────────┘ └─────────────┘ │
│ │ │ │ │
│ │ ▼ │ │
│ │ ┌─────────────────┐ │ │
│ │ │ Types │ │ │
│ └───────────────▶│─────────────────│◀─────────────┘ │
│ │ 📝 BlockData │ │
│ │ 📝 ExplorerNode │ │
│ └─────────────────┘ │
│ │
├─────────────────────────────────────────────────────────────────────────┤
│ Selected: Memory Service │
│ ──────────────────────────────────────────────────── │
│ Handles conversation persistence and context compaction. │
│ Uses summarization to maintain coherent history. │
│ │
│ Contains: MemoryManager, CompactionService, store(), retrieve() │
│ Used by: Agent, Context │
│ [View Code] [Drill Down] [Explain] │
└─────────────────────────────────────────────────────────────────────────┘

Key Interactions

1. Initial view: Show L1 groups (directories/subsystems) as boxes
2. Click group: Expand to show L2 (files/components) inside
3. Click node: Show details in bottom panel
4. Double-click node: Drill down into that node (L3+ if it has children)
5. Edges: Show import/dependency relationships
6. Zoom out: See high-level architecture
7. Zoom in: See individual files/functions

Updated Plan Summary
┌─────────────────────┬──────────────────────────────────────┬────────────────────────────────────────┐
│ Component │ Technology │ Why │
├─────────────────────┼──────────────────────────────────────┼────────────────────────────────────────┤
│ Indexer runtime │ Node.js + TypeScript │ Your preference, tree-sitter supported │
├─────────────────────┼──────────────────────────────────────┼────────────────────────────────────────┤
│ AST parsing │ tree-sitter + tree-sitter-typescript │ Native bindings, fast │
├─────────────────────┼──────────────────────────────────────┼────────────────────────────────────────┤
│ Graph visualization │ React Flow (@xyflow/react) │ Grouping, edges, zoom, pan │
├─────────────────────┼──────────────────────────────────────┼────────────────────────────────────────┤
│ Auto-layout │ dagre or elkjs │ Clean automatic positioning │
├─────────────────────┼──────────────────────────────────────┼────────────────────────────────────────┤
│ Code viewer │ Monaco (optional) │ VSCode-quality highlighting │
├─────────────────────┼──────────────────────────────────────┼────────────────────────────────────────┤
│ Storage │ JSON file │ Simple, debuggable │
├─────────────────────┼──────────────────────────────────────┼────────────────────────────────────────┤
│ LLM │ Claude API / OpenAI │ For summaries │
└─────────────────────┴──────────────────────────────────────┴────────────────────────────────────────┘
