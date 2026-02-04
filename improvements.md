# Improvements

## File discovery

- [ ] Consider swapping the custom walker in `src/indexer/discovery.ts` for a library

Candidates:

- `fdir` (fast traversal). Keep `ignore` + size filtering logic.
- `fast-glob` / `globby` (glob-based). Validate gitignore semantics + perf.
- `ignore-walk` (ignore-file focused). Useful if we need nested `.gitignore` semantics.

Evaluation criteria:

- Correctness: `.gitignore` behavior (including nested rules if needed)
- Speed on large repos
- Cross-platform path handling
- TypeScript typings + maintainability

## Tree-sitter robustness

- [ ] Investigate why `tree-sitter` throws `Error: Invalid argument` on some real TS/TSX inputs (seen in `../opencode`)
- [ ] Consider alternatives if this persists:
  - WASM runtime (`web-tree-sitter`) to avoid native binding edge cases
  - Upgrading to newer tree-sitter/grammars (may require resolving peer dependency constraints)
  - Fallback import extraction for failed files (regex-based; keep edges low-confidence)
