import fs from 'node:fs/promises';
import path from 'node:path';
import ignore, { type Ignore } from 'ignore';

export type Language = 'typescript' | 'tsx' | 'javascript' | 'jsx' | 'unknown';

export interface DiscoveredFile {
  /** Repo-relative path using POSIX separators. */
  path: string;
  absolutePath: string;
  language: Language;
  sizeBytes: number;
}

export interface DiscoveryConfig {
  /** File extensions to include (e.g. ['.ts', '.tsx']). Defaults to TS/TSX/JS/JSX. */
  includeExtensions?: string[];

  /** Directory names to skip entirely. */
  excludeDirNames?: string[];

  /** Gitignore-style patterns (relative to repo root). */
  excludePatterns?: string[];

  /** Skip files larger than this size (bytes). Defaults to 1 MiB. */
  maxFileSizeBytes?: number;

  /** If true (default), read and apply {repo}/.gitignore patterns. */
  respectGitignore?: boolean;
}

const DEFAULT_INCLUDE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx'];
const DEFAULT_EXCLUDE_DIR_NAMES = [
  '.git',
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.code-explorer',
  '__pycache__',
];
const DEFAULT_MAX_FILE_SIZE_BYTES = 1024 * 1024;

function toPosixPath(p: string): string {
  return p.split(path.sep).join('/');
}

function detectLanguage(filePath: string): Language {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.ts':
      return 'typescript';
    case '.tsx':
      return 'tsx';
    case '.js':
      return 'javascript';
    case '.jsx':
      return 'jsx';
    default:
      return 'unknown';
  }
}

async function readGitignore(repoRoot: string): Promise<string[]> {
  const gitignorePath = path.join(repoRoot, '.gitignore');
  try {
    const text = await fs.readFile(gitignorePath, 'utf8');
    return text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .filter((line) => !line.startsWith('#'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw err;
  }
}

function buildIgnoreMatcher(patterns: string[]): Ignore {
  const ig = ignore();
  ig.add(patterns);
  return ig;
}

async function walkDir(
  repoRoot: string,
  absoluteDirPath: string,
  config: Required<Pick<DiscoveryConfig, 'includeExtensions' | 'excludeDirNames' | 'maxFileSizeBytes'>>,
  ig: Ignore,
): Promise<DiscoveredFile[]> {
  const entries = await fs.readdir(absoluteDirPath, { withFileTypes: true });
  const out: DiscoveredFile[] = [];

  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      continue;
    }

    const absPath = path.join(absoluteDirPath, entry.name);
    const relPath = toPosixPath(path.relative(repoRoot, absPath));

    if (entry.isDirectory()) {
      if (config.excludeDirNames.includes(entry.name)) {
        continue;
      }

      // For directory matches, pass a trailing slash for gitignore semantics.
      if (ig.ignores(`${relPath}/`)) {
        continue;
      }

      out.push(
        ...(await walkDir(repoRoot, absPath, config, ig)),
      );
      continue;
    }

    if (!entry.isFile()) {
      continue;
    }

    if (ig.ignores(relPath)) {
      continue;
    }

    const ext = path.extname(entry.name).toLowerCase();
    if (!config.includeExtensions.includes(ext)) {
      continue;
    }

    const stat = await fs.stat(absPath);
    if (stat.size > config.maxFileSizeBytes) {
      continue;
    }

    out.push({
      path: relPath,
      absolutePath: absPath,
      language: detectLanguage(entry.name),
      sizeBytes: stat.size,
    });
  }

  return out;
}

export async function discoverFiles(repoPath: string, config: DiscoveryConfig = {}): Promise<DiscoveredFile[]> {
  const repoRoot = path.resolve(repoPath);

  const includeExtensions = (config.includeExtensions ?? DEFAULT_INCLUDE_EXTENSIONS).map((ext) => ext.toLowerCase());
  const excludeDirNames = config.excludeDirNames ?? DEFAULT_EXCLUDE_DIR_NAMES;
  const maxFileSizeBytes = config.maxFileSizeBytes ?? DEFAULT_MAX_FILE_SIZE_BYTES;
  const respectGitignore = config.respectGitignore ?? true;

  const gitignorePatterns = respectGitignore ? await readGitignore(repoRoot) : [];
  const ignorePatterns = [...gitignorePatterns, ...(config.excludePatterns ?? [])];
  const ig = buildIgnoreMatcher(ignorePatterns);

  const files = await walkDir(repoRoot, repoRoot, { includeExtensions, excludeDirNames, maxFileSizeBytes }, ig);
  files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}
