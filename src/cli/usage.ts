export function helpText(): string {
  return [
    'code-explorer',
    '',
    'Usage:',
    '  code-explorer index <repo_path> [--force] [--depth <n>] [--no-enrich]',
    '  code-explorer status <repo_path>',
    '  code-explorer export <repo_path> [--out <path>]',
    '  code-explorer group <repo_path>',
    '',
    'Global options:',
    '  -h, --help     Show help',
    '  -v, --version  Show version',
  ].join('\n');
}
