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

export interface GroupIndex {
  root_ids: string[];
  nodes: Record<string, GroupNode>;
  edges: GroupEdge[];
}

export interface IndexMeta {
  repo_path: string;
  repo_name: string;
  indexed_at: string;
  git_commit: string | null;
  file_count: number;
  entity_count: number;
  index_version: string;
}

export interface CodemapIndex {
  meta: IndexMeta;
  groups?: GroupIndex;
}
