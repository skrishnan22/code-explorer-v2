import type { Language } from './discovery';

export type EntityType = 'function' | 'class' | 'method' | 'type' | 'interface' | 'const' | 'enum';
export type Visibility = 'public' | 'private' | 'protected' | null;

export interface ParsedFile {
  path: string;
  language: Language;
  entities: Entity[];
  imports: Import[];
  exports: Export[];
}

export interface Entity {
  type: EntityType;
  name: string;
  signature: string;
  docstring: string | null;
  line_start: number;
  line_end: number;
  parent: string | null;
  children: string[];
  visibility: Visibility;
}

export interface Import {
  from: string;
  symbols: string[];
  is_external: boolean;
  is_type_only: boolean;
}

export interface Export {
  name: string;
  type: EntityType;
  is_default: boolean;
}
