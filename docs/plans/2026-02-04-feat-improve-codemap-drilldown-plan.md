---
title: "feat: Improve codemap drilldown and summaries"
type: feat
date: 2026-02-04
---

# Improve codemap drilldown and summaries

## Overview
The current map output is dominated by filesystem structure and import edges, which makes drilldown feel shallow and unhelpful. This plan upgrades the indexing pipeline to use the TypeScript compiler API for alias-aware imports and symbol usage edges, adds deterministic clustering for themes/components, and limits LLM summaries to grouping levels only. File and entity summaries remain on-demand and cached.

## Problem Statement / Motivation
- Drilldown lacks “where used” and call relationships, so users can’t follow behavior from group → file → function.
- Import edges are relative-only; path aliases (e.g. `@/…`) and monorepo configs break dependency signal.
- Grouping is LLM-only over a limited candidate list, which tends to mirror folder structure rather than subsystem boundaries.
- Summaries are missing (`summary: null` across nodes), so the UI can’t explain purpose at each level.

## Proposed Solution
### 1) TS compiler-based usage graph
- Build TS programs per `tsconfig.json` (monorepo-aware) and resolve module specifiers using the compiler checker.
- Extract:
  - Alias-aware import edges (file → file).
  - Symbol reference edges (entity → entity or file → file).
  - Call edges where resolvable (function/method call sites).
- Merge this with the existing `CodeGraph` model and keep `contains` edges for structure.

### 2) Deterministic clustering (no hardcoded taxonomy)
- Condense strongly connected components (SCC) to stabilize cycles.
- Apply community detection (Louvain/Leiden) to the weighted file graph to form **components**.
- Cluster components into **themes** using a second pass (same algorithm, coarser graph).
- Use deterministic labels derived from:
  - Dominant path prefixes.
  - Exported symbol tokens.
  - External system tags (from dependency detection).

### 3) LLM summaries at grouping levels only
- Summarize **theme/component/module** groups with spliced prompts (4–5 parallel calls per batch).
- Prompt slices include: top member files, representative edges, top exports, and short docstrings.
- Store summaries in `groups.nodes[*].summary` and `has_summary` flags.

### 4) On-demand file/entity summaries
- Generate file or entity summaries only when a user drills into them.
- Cache summaries with a versioned key (file hash + graph version + index version).

## Technical Considerations
- **Multi-tsconfig:** Build one program per `tsconfig.json` and merge by normalized file path (prefer nearest config).
- **Partial indexing:** When indexing a subdir, represent out-of-scope imports as `external` nodes.
- **Performance:** Add stage budgets and progressive updates (index first, then usage edges, then clustering, then summaries).
- **Edge semantics:** Define `references` vs `calls` explicitly; keep type-only imports from inflating edges.
- **Fallbacks:** If compiler indexing fails, fall back to tree-sitter import edges + deterministic labels.

## UX States & Messaging
- **Indexing stages:** Show progress for discovery → parse → compiler graph → clustering → summaries.
- **Partial coverage:** Surface a “partial index” badge when only a subtree or subset of tsconfigs is indexed.
- **Summary status:** Distinguish “not generated”, “generating”, “cached”, and “failed” states per group.
- **Fallback notice:** If TS compiler fails, show a banner that the map is using tree-sitter imports only.

## Error & Edge Semantics Catalog
- **Compiler failure:** `TS_COMPILER_FAILED` with guidance to check `tsconfig` and memory limits.
- **Alias resolution miss:** `IMPORT_UNRESOLVED` tagged to file and specifier.
- **Edge types:**
  - `imports`: module specifier resolves to file.
  - `references`: symbol reference without direct call (type usage, property access).
  - `calls`: call site resolved to callable symbol.

## Acceptance Criteria
- [ ] Alias imports resolve correctly across monorepo `tsconfig` boundaries.
- [ ] Usage edges support “where used” drilldown for `packages/opencode/src/acp/agent.ts`.
- [ ] Clustering yields stable theme/component groupings across repeated runs with no code changes.
- [ ] LLM summaries are generated only for grouping levels (theme/component/module).
- [ ] File/entity summaries are on-demand and cached.
- [ ] UI can display summaries and usage edges without blocking navigation.

## Success Metrics
- 80%+ of theme/component groups have non-empty summaries.
- 90%+ of alias imports resolved in the `opencode` repo.
- Drilldown to a function shows at least one “used by” edge in the agents slice.
- Index completes within a target budget (TBD) for ~1k files with progressive UI updates.

## Dependencies & Risks
- TS compiler memory usage on large monorepos.
- Multiple `tsconfig` projects may overlap and cause duplicate edges if merge logic is weak.
- LLM concurrency/rate limits for summary batches.
- Labeling heuristics may produce generic names for ambiguous clusters.

## Open Questions
- What is the merge strategy for multiple `tsconfig` projects that share files (nearest config, explicit priority, or de-dupe by file hash)?
- How should partial indexing represent out-of-scope imports: `external` nodes, or drop edges entirely?
- What cache keys/invalidation rules should summaries use (git SHA vs file hash vs index version)?
- What are the time/memory budgets for TS compiler indexing and clustering in large repos?
- What is the label precedence order when path prefix and symbol tokens disagree?

## References & Research
### Internal
- `2026-02-03-static-analysis-indexing-design.md`
- `src/indexer/indexer.ts`
- `src/indexer/parser.ts`
- `src/indexer/graph.ts`
- `src/indexer/grouping.ts`
- `src/indexer/tree.ts`
- `improvements.md`

### External
- Sourcetrail symbol/reference indexing: https://github.com/CoatiSoftware/Sourcetrail
- code2flow (AST call graph): https://github.com/scottrogowski/code2flow
- pyan (Python call graph): https://github.com/Technologicat/pyan
- dependency-cruiser (import graph): https://github.com/sverweij/dependency-cruiser
- Graphviz clusters: https://graphviz.org/documentation/
- Louvain/Leiden clustering: https://github.com/taynaud/python-louvain, https://github.com/vtraag/leidenalg
