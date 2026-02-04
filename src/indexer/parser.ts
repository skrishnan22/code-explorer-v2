import fs from 'node:fs/promises';
import path from 'node:path';
import Parser from 'tree-sitter';

import type { DiscoveredFile, Language } from './discovery';
import type { Entity, Import, ParsedFile, Visibility } from './model';

type TreeSitterLanguage = any;
type SyntaxNode = Parser.SyntaxNode;

const TS_GRAMMARS = require('tree-sitter-typescript') as {
  typescript: TreeSitterLanguage;
  tsx: TreeSitterLanguage;
};
const JS_GRAMMAR = require('tree-sitter-javascript') as TreeSitterLanguage;

const PARSERS: Partial<Record<Language, Parser>> = {};

function parserFor(language: Language): Parser {
  const existing = PARSERS[language];
  if (existing) {
    return existing;
  }

  const parser = new Parser();
  switch (language) {
    case 'typescript':
      parser.setLanguage(TS_GRAMMARS.typescript);
      break;
    case 'tsx':
      parser.setLanguage(TS_GRAMMARS.tsx);
      break;
    case 'javascript':
      parser.setLanguage(JS_GRAMMAR);
      break;
    case 'jsx':
      parser.setLanguage(JS_GRAMMAR);
      break;
    default:
      throw new Error(`Unsupported language for parsing: ${language}`);
  }

  PARSERS[language] = parser;
  return parser;
}

function docstringAnchorStartIndex(node: SyntaxNode): number {
  const parent = node.parent;
  if (!parent) {
    return node.startIndex;
  }
  if (parent.type === 'export_statement' || parent.type === 'export_default_declaration') {
    return parent.startIndex;
  }
  return node.startIndex;
}

function isExternalImport(specifier: string): boolean {
  return !(specifier.startsWith('./') || specifier.startsWith('../'));
}

function unquoteStringLiteral(lit: string): string {
  const trimmed = lit.trim();
  if (trimmed.length < 2) {
    return trimmed;
  }
  const first = trimmed[0];
  const last = trimmed[trimmed.length - 1];
  if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function toLineRange(node: SyntaxNode): [number, number] {
  const start = node.startPosition.row + 1;
  // endPosition is exclusive; convert to inclusive-ish line range.
  let end = node.endPosition.row + 1;
  if (node.endPosition.column === 0) {
    end = Math.max(1, node.endPosition.row);
  }
  return [start, Math.max(start, end)];
}

function extractLeadingJsDoc(source: string, startIndex: number): string | null {
  let i = startIndex;
  while (i > 0 && /\s/.test(source[i - 1] ?? '')) {
    i -= 1;
  }

  if (i < 2 || source.slice(i - 2, i) !== '*/') {
    return null;
  }

  const start = source.lastIndexOf('/**', i - 2);
  if (start === -1) {
    return null;
  }

  // Ensure there isn't another block comment start after the JSDoc start.
  const otherBlockStart = source.lastIndexOf('/*', i - 2);
  if (otherBlockStart !== -1 && otherBlockStart > start) {
    return null;
  }

  const raw = source.slice(start + 3, i - 2);
  const lines = raw.split(/\r?\n/);
  const cleaned = lines
    .map((line) => line.replace(/^\s*\*?\s?/, '').replace(/\s+$/, ''))
    .join('\n')
    .trim();

  return cleaned.length > 0 ? cleaned : null;
}

function collectImportSymbols(importClause: SyntaxNode | null): string[] {
  if (!importClause) {
    return [];
  }

  const symbols: string[] = [];

  for (const child of importClause.namedChildren) {
    if (child.type === 'identifier') {
      symbols.push(child.text);
      continue;
    }

    if (child.type === 'namespace_import') {
      const ident = child.namedChildren.find((c) => c.type === 'identifier');
      if (ident) {
        symbols.push(`* as ${ident.text}`);
      }
      continue;
    }

    if (child.type === 'named_imports') {
      for (const spec of child.namedChildren) {
        if (spec.type !== 'import_specifier') {
          continue;
        }

        const nameNode = spec.childForFieldName('name') ?? spec.namedChildren[0] ?? null;
        const aliasNode = spec.childForFieldName('alias');
        if (!nameNode) {
          continue;
        }

        if (aliasNode) {
          symbols.push(`${nameNode.text} as ${aliasNode.text}`);
        } else {
          symbols.push(nameNode.text);
        }
      }
    }
  }

  return symbols;
}

function extractImports(root: SyntaxNode, source: string): Import[] {
  const importNodes = root.descendantsOfType('import_statement');
  const imports: Import[] = [];

  for (const node of importNodes) {
    const sourceNode = node.childForFieldName('source') ?? node.namedChildren.find((c) => c.type === 'string') ?? null;
    if (!sourceNode) {
      continue;
    }

    const from = unquoteStringLiteral(sourceNode.text);
    const text = node.text.trimStart();
    const isTypeOnly = /^import\s+type\b/.test(text);
    const importClause = node.namedChildren.find((c) => c.type === 'import_clause') ?? null;
    const symbols = collectImportSymbols(importClause);

    imports.push({
      from,
      symbols,
      is_external: isExternalImport(from),
      is_type_only: isTypeOnly,
    });
  }

  return imports;
}

function parseVisibility(prefixText: string): Visibility {
  if (/\bprivate\b/.test(prefixText)) {
    return 'private';
  }
  if (/\bprotected\b/.test(prefixText)) {
    return 'protected';
  }
  if (/\bpublic\b/.test(prefixText)) {
    return 'public';
  }
  return null;
}

function isAsync(prefixText: string): boolean {
  return /\basync\b/.test(prefixText);
}

function isStatic(prefixText: string): boolean {
  return /\bstatic\b/.test(prefixText);
}

function functionSignature(name: string, paramsText: string, returnText: string | null, asyncFlag: boolean): string {
  const rt = returnText ? returnText : '';
  const asyncPrefix = asyncFlag ? 'async ' : '';
  return `${asyncPrefix}function ${name}${paramsText}${rt}`.trim();
}

function arrowSignature(
  keyword: string | null,
  name: string,
  paramsText: string,
  returnText: string | null,
  asyncFlag: boolean,
): string {
  const rt = returnText ? returnText : '';
  const asyncPrefix = asyncFlag ? 'async ' : '';
  const kw = keyword ? `${keyword} ` : '';
  return `${kw}${name} = ${asyncPrefix}${paramsText}${rt} =>`.trim();
}

function classSignature(name: string, heritageText: string | null): string {
  return heritageText ? `class ${name} ${heritageText}`.trim() : `class ${name}`;
}

function methodSignature(
  name: string,
  paramsText: string,
  returnText: string | null,
  visibility: Visibility,
  staticFlag: boolean,
  asyncFlag: boolean,
): string {
  const parts: string[] = [];
  if (visibility) {
    parts.push(visibility);
  }
  if (staticFlag) {
    parts.push('static');
  }
  if (asyncFlag) {
    parts.push('async');
  }
  const rt = returnText ? returnText : '';
  parts.push(`${name}${paramsText}${rt}`);
  return parts.join(' ').trim();
}

function extractTopLevelDeclarationNodes(root: SyntaxNode): SyntaxNode[] {
  const out: SyntaxNode[] = [];

  for (const child of root.namedChildren) {
    if (child.type === 'export_statement') {
      const decl = child.namedChildren.find((c) =>
        c.type === 'function_declaration' || c.type === 'class_declaration' || c.type === 'lexical_declaration' || c.type === 'variable_declaration',
      );
      if (decl) {
        out.push(decl);
      }
      continue;
    }

    if (child.type === 'export_default_declaration') {
      const decl = child.namedChildren.find((c) => c.type === 'function_declaration' || c.type === 'class_declaration');
      if (decl) {
        out.push(decl);
      }
      continue;
    }

    out.push(child);
  }

  return out;
}

function extractVariableFunctionEntities(node: SyntaxNode, source: string): Entity[] {
  // Covers: const foo = () => {}  / const foo = function() {}
  const declText = node.text;
  const keywordMatch = declText.match(/\b(const|let|var)\b/);
  const keyword = keywordMatch ? keywordMatch[1] : null;

  const entities: Entity[] = [];
  const declarators = node.descendantsOfType('variable_declarator');
  for (const decl of declarators) {
    const nameNode = decl.childForFieldName('name');
    const valueNode = decl.childForFieldName('value');
    if (!nameNode || nameNode.type !== 'identifier' || !valueNode) {
      continue;
    }

    if (valueNode.type !== 'arrow_function' && valueNode.type !== 'function') {
      continue;
    }

    const paramsNode = valueNode.childForFieldName('parameters');
    if (!paramsNode) {
      continue;
    }

    const returnTypeNode = valueNode.childForFieldName('return_type');
    const prefix = source.slice(valueNode.startIndex, paramsNode.startIndex);
    const asyncFlag = isAsync(prefix);

    const [line_start, line_end] = toLineRange(decl);
    entities.push({
      type: 'function',
      name: nameNode.text,
      signature: arrowSignature(keyword, nameNode.text, paramsNode.text, returnTypeNode?.text ?? null, asyncFlag),
      docstring: extractLeadingJsDoc(source, docstringAnchorStartIndex(node)),
      line_start,
      line_end,
      parent: null,
      children: [],
      visibility: null,
    });
  }

  return entities;
}

function extractEntities(root: SyntaxNode, source: string): Entity[] {
  const entities: Entity[] = [];
  const top = extractTopLevelDeclarationNodes(root);

  for (const node of top) {
    if (node.type === 'function_declaration') {
      const nameNode = node.childForFieldName('name');
      const paramsNode = node.childForFieldName('parameters');
      if (!nameNode || !paramsNode) {
        continue;
      }

      const returnTypeNode = node.childForFieldName('return_type');
      const prefix = source.slice(node.startIndex, nameNode.startIndex);
      const asyncFlag = isAsync(prefix);
      const [line_start, line_end] = toLineRange(node);

      entities.push({
        type: 'function',
        name: nameNode.text,
        signature: functionSignature(nameNode.text, paramsNode.text, returnTypeNode?.text ?? null, asyncFlag),
        docstring: extractLeadingJsDoc(source, docstringAnchorStartIndex(node)),
        line_start,
        line_end,
        parent: null,
        children: [],
        visibility: null,
      });
      continue;
    }

    if (node.type === 'class_declaration') {
      const nameNode = node.childForFieldName('name');
      const bodyNode = node.childForFieldName('body');
      if (!nameNode || !bodyNode) {
        continue;
      }

      const heritageNode = node.namedChildren.find((c) => c.type === 'class_heritage') ?? null;
      const heritageText = heritageNode ? heritageNode.text : null;
      const [line_start, line_end] = toLineRange(node);

      const classEntity: Entity = {
        type: 'class',
        name: nameNode.text,
        signature: classSignature(nameNode.text, heritageText),
        docstring: extractLeadingJsDoc(source, docstringAnchorStartIndex(node)),
        line_start,
        line_end,
        parent: null,
        children: [],
        visibility: null,
      };

      const methodNodes = bodyNode.descendantsOfType('method_definition');
      for (const methodNode of methodNodes) {
        const methodNameNode = methodNode.childForFieldName('name');
        const paramsNode = methodNode.childForFieldName('parameters');
        if (!methodNameNode || !paramsNode) {
          continue;
        }

        const returnTypeNode = methodNode.childForFieldName('return_type');
        const prefix = source.slice(methodNode.startIndex, methodNameNode.startIndex);

        const visibility = parseVisibility(prefix);
        const staticFlag = isStatic(prefix);
        const asyncFlag = isAsync(prefix);
        const [mStart, mEnd] = toLineRange(methodNode);

        const methodName = methodNameNode.text;
        classEntity.children.push(methodName);
        entities.push({
          type: 'method',
          name: methodName,
          signature: methodSignature(methodName, paramsNode.text, returnTypeNode?.text ?? null, visibility, staticFlag, asyncFlag),
          docstring: extractLeadingJsDoc(source, methodNode.startIndex),
          line_start: mStart,
          line_end: mEnd,
          parent: nameNode.text,
          children: [],
          visibility,
        });
      }

      entities.push(classEntity);
      continue;
    }

    if (node.type === 'lexical_declaration' || node.type === 'variable_declaration') {
      entities.push(...extractVariableFunctionEntities(node, source));
      continue;
    }
  }

  return entities;
}

export async function parseFile(file: DiscoveredFile): Promise<ParsedFile> {
  const parser = parserFor(file.language);
  const source = await fs.readFile(file.absolutePath, 'utf8');
  const tree = parser.parse(source);

  return {
    path: file.path,
    language: file.language,
    entities: extractEntities(tree.rootNode, source),
    imports: extractImports(tree.rootNode, source),
    exports: [],
  };
}

export async function parseFileAtPath(repoRoot: string, repoRelativePath: string): Promise<ParsedFile> {
  const absolutePath = path.join(repoRoot, repoRelativePath);
  const ext = path.extname(repoRelativePath).toLowerCase();
  let language: Language = 'unknown';
  if (ext === '.ts') language = 'typescript';
  if (ext === '.tsx') language = 'tsx';
  if (ext === '.js') language = 'javascript';
  if (ext === '.jsx') language = 'jsx';

  return parseFile({
    path: repoRelativePath,
    absolutePath,
    language,
    sizeBytes: 0,
  });
}
