import { useMemo, useState, type MouseEvent as ReactMouseEvent, type CSSProperties } from 'react';
import {
  ReactFlow,
  Background,
  Controls,
  BackgroundVariant,
  MarkerType,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';

import { sampleIndex } from './sample';
import type { CodemapIndex, GroupEdge, GroupIndex, GroupNode } from './types';

type ViewMode = 'map' | 'focus';

type GroupTone = {
  background: string;
  border: string;
  pill: string;
  pillText: string;
};

type GroupContainerData = Record<string, unknown> & {
  label: string;
  kind: GroupNode['type'];
  tone: GroupTone;
  componentCount: number;
  moreCount: number;
};

type ComponentNodeData = Record<string, unknown> & {
  label: string;
  kind: GroupNode['type'];
  accent: string;
  icon: string;
};

type GroupContainerNode = Node<Record<string, unknown>, 'theme-container'>;
type ComponentNodeType = Node<Record<string, unknown>, 'component'>;

const GROUP_TONES: GroupTone[] = [
  { background: '#eaf1ff', border: '#c9dafc', pill: '#5a7ddb', pillText: '#ffffff' },
  { background: '#f4efe4', border: '#e0c89f', pill: '#a47b31', pillText: '#ffffff' },
  { background: '#eaf4ee', border: '#b7d4c1', pill: '#4c8a60', pillText: '#ffffff' },
  { background: '#f6eef2', border: '#e0c0cf', pill: '#a36a84', pillText: '#ffffff' },
  { background: '#eef6f4', border: '#bfded7', pill: '#3f8f8a', pillText: '#ffffff' },
  { background: '#f9f0e6', border: '#e5c5a6', pill: '#c27b3c', pillText: '#ffffff' },
  { background: '#eef1f7', border: '#c6d0e6', pill: '#5c6fa8', pillText: '#ffffff' },
];

const COMPONENT_ACCENTS = ['#4d74d0', '#a66d2a', '#3d8a64', '#8b5978', '#2f827b', '#c06e2b'];

const GROUP_WIDTH = 260;
const GROUP_PADDING_X = 20;
const GROUP_PADDING_TOP = 42;
const COMPONENT_HEIGHT = 42;
const COMPONENT_GAP = 10;
const GROUP_GAP_X = 140;
const GROUP_GAP_Y = 100;
const MAX_COMPONENTS_VISIBLE = 6;

function GroupContainer({ data }: NodeProps<GroupContainerNode>) {
  const nodeData = data as GroupContainerData;
  const childLabel =
    nodeData.kind === 'theme'
      ? 'components'
      : nodeData.kind === 'component'
        ? 'modules'
        : 'items';
  return (
    <div
      className="group-node"
      style={{
        '--group-bg': nodeData.tone.background,
        '--group-border': nodeData.tone.border,
        '--group-pill': nodeData.tone.pill,
        '--group-pill-text': nodeData.tone.pillText,
      } as CSSProperties}
    >
      <div className="group-node__pill">{nodeData.label}</div>
      <div className="group-node__meta">
        {nodeData.componentCount} {childLabel}
        {nodeData.moreCount > 0 ? ` +${nodeData.moreCount} more` : ''}
      </div>
    </div>
  );
}

function ComponentNode({ data }: NodeProps<ComponentNodeType>) {
  const nodeData = data as ComponentNodeData;
  return (
    <div className="component-node">
      <span className="component-node__icon" style={{ background: nodeData.accent }}>
        {nodeData.icon}
      </span>
      <span className="component-node__label">{nodeData.label}</span>
    </div>
  );
}

const nodeTypes = {
  'theme-container': GroupContainer,
  component: ComponentNode,
} as const;

function buildParentMap(groups: GroupIndex): Map<string, string> {
  const parentById = new Map<string, string>();
  for (const group of Object.values(groups.nodes)) {
    for (const childId of group.children) {
      parentById.set(childId, group.id);
    }
  }
  return parentById;
}

function resolveRoot(id: string, parentById: Map<string, string>): string {
  let current = id;
  while (parentById.has(current)) {
    current = parentById.get(current) as string;
  }
  return current;
}

function groupStats(groups: GroupIndex | undefined): { themeCount: number; componentCount: number } {
  if (!groups) {
    return { themeCount: 0, componentCount: 0 };
  }
  let themeCount = 0;
  let componentCount = 0;
  for (const node of Object.values(groups.nodes)) {
    if (node.type === 'theme') {
      themeCount += 1;
    } else if (node.type === 'component') {
      componentCount += 1;
    }
  }
  return { themeCount, componentCount };
}

function iconForLabel(label: string): string {
  const letters = label
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(0, 2)
    .toUpperCase();
  return letters.length > 0 ? letters : 'ND';
}

function layoutGroups(groups: GroupIndex, viewMode: ViewMode, focusId: string | null) {
  const parentById = buildParentMap(groups);
  const rootIds = groups.root_ids.filter((id) => groups.nodes[id]);
  const visibleRoots = viewMode === 'focus' && focusId ? [focusId] : rootIds;

  const layout = visibleRoots.map((id, index) => {
    const group = groups.nodes[id];
    const children = group?.children ?? [];
    const visibleChildren = children.slice(0, MAX_COMPONENTS_VISIBLE);
    const rows = visibleChildren.length;
    const height =
      GROUP_PADDING_TOP +
      rows * COMPONENT_HEIGHT +
      Math.max(0, rows - 1) * COMPONENT_GAP +
      24;
    return { id, index, group, height, visibleChildren, children };
  });

  const columns = Math.min(3, Math.max(1, Math.ceil(Math.sqrt(layout.length))));
  const rowHeights: number[] = [];
  for (const item of layout) {
    const row = Math.floor(item.index / columns);
    rowHeights[row] = Math.max(rowHeights[row] ?? 0, item.height);
  }

  const rowOffsets: number[] = [];
  let acc = 40;
  for (let i = 0; i < rowHeights.length; i += 1) {
    rowOffsets[i] = acc;
    acc += rowHeights[i] + GROUP_GAP_Y;
  }

  const nodes: Node[] = [];
  const componentIds = new Set<string>();

  for (const item of layout) {
    if (!item.group) {
      continue;
    }
    const col = item.index % columns;
    const row = Math.floor(item.index / columns);
    const x = 60 + col * (GROUP_WIDTH + GROUP_GAP_X);
    const y = rowOffsets[row] ?? 40;

    const tone = GROUP_TONES[item.index % GROUP_TONES.length];
    nodes.push({
      id: item.group.id,
      type: 'theme-container',
      position: { x, y },
      data: {
        label: item.group.name,
        kind: item.group.type,
        tone,
        componentCount: item.children.length,
        moreCount: Math.max(0, item.children.length - item.visibleChildren.length),
      } satisfies GroupContainerData,
      style: {
        width: GROUP_WIDTH,
        height: item.height,
      },
      selectable: true,
    });

    item.visibleChildren.forEach((childId, childIndex) => {
      const child = groups.nodes[childId];
      if (!child) {
        return;
      }
      componentIds.add(childId);
      const childY = GROUP_PADDING_TOP + childIndex * (COMPONENT_HEIGHT + COMPONENT_GAP);

      nodes.push({
        id: childId,
        type: 'component',
        position: { x: GROUP_PADDING_X, y: childY },
        parentId: item.group.id,
        extent: 'parent',
        data: {
          label: child.name,
          kind: child.type,
          accent: COMPONENT_ACCENTS[childIndex % COMPONENT_ACCENTS.length],
          icon: iconForLabel(child.name),
        } satisfies ComponentNodeData,
      });
    });
  }

  const edges = groups.edges
    .filter((edge) => componentIds.has(edge.from) && componentIds.has(edge.to))
    .map((edge) => {
      const strength = Math.min(1, edge.weight / 6);
      const width = 1.2 + strength * 2.4;
      const isExternal = edge.type === 'uses_external';
      return {
        id: `${edge.from}->${edge.to}`,
        source: edge.from,
        target: edge.to,
        type: 'smoothstep' as const,
        markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
        style: {
          strokeWidth: width,
          stroke: isExternal ? '#8b7f6c' : '#7aa6ff',
          strokeDasharray: isExternal ? '6 6' : undefined,
        },
      } as Edge;
    });

  return { nodes, edges, parentById };
}

function getSelectedGroup(groups: GroupIndex | undefined, selectedId: string | null): GroupNode | null {
  if (!groups || !selectedId) {
    return null;
  }
  return groups.nodes[selectedId] ?? null;
}

export default function App() {
  const [index, setIndex] = useState<CodemapIndex>(sampleIndex);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [fileLabel, setFileLabel] = useState<string>('Sample');
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('map');
  const [focusId, setFocusId] = useState<string | null>(null);

  const groups = index.groups;
  const stats = useMemo(() => groupStats(groups), [groups]);

  const layout = useMemo(() => {
    if (!groups) {
      return { nodes: [] as Node[], edges: [] as Edge[], parentById: new Map<string, string>() };
    }
    return layoutGroups(groups, viewMode, focusId);
  }, [groups, viewMode, focusId]);

  const selectedGroup = useMemo(() => getSelectedGroup(groups, selectedId), [groups, selectedId]);

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) {
      return;
    }
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as CodemapIndex;
      if (!parsed.groups) {
        throw new Error('Index JSON has no groups. Run `code-explorer group` first.');
      }
      setIndex(parsed);
      setSelectedId(null);
      setFileLabel(file.name);
      setError(null);
      setViewMode('map');
      setFocusId(null);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const selectedParent = selectedId && layout.parentById.get(selectedId);
  const selectedRoot = selectedId && groups ? resolveRoot(selectedId, layout.parentById) : null;
  const selectedHasChildren = (selectedGroup?.children?.length ?? 0) > 0;
  const focusTargetId = selectedGroup
    ? selectedGroup.type === 'theme'
      ? selectedGroup.id
      : selectedHasChildren
        ? selectedGroup.id
        : selectedRoot
    : selectedRoot;

  const focusGroup = (targetId: string | null) => {
    if (!targetId) {
      return;
    }
    setViewMode('focus');
    setFocusId(targetId);
  };

  return (
    <div className="app">
      <header className="app-header">
        <div className="app-brand">
          <div className="app-title">Code Explorer</div>
          <div className="app-subtitle">Codemap preview</div>
        </div>
        <div className="app-controls">
          <div className="app-meta">
            <span>{index.meta.repo_name}</span>
            <span>{stats.themeCount} themes</span>
            <span>{stats.componentCount} components</span>
          </div>
          <label className="file-button">
            Load index.json
            <input type="file" accept="application/json" onChange={handleFileChange} />
          </label>
          <button
            className="ghost-button"
            onClick={() => {
              setIndex(sampleIndex);
              setSelectedId(null);
              setFileLabel('Sample');
              setError(null);
              setViewMode('map');
              setFocusId(null);
            }}
            type="button"
          >
            Reset sample
          </button>
        </div>
      </header>

      <div className="map-shell">
        <div className="map-toolbar">
          <span>Loaded: {fileLabel}</span>
          {error ? <span className="map-error">{error}</span> : null}
          <div className="map-actions">
            <button
              className={`pill-button ${viewMode === 'map' ? 'pill-button--active' : ''}`}
              onClick={() => {
                setViewMode('map');
                setFocusId(null);
              }}
              type="button"
            >
              All themes
            </button>
            <button
              className={`pill-button ${viewMode === 'focus' ? 'pill-button--active' : ''}`}
              onClick={() => focusGroup(focusTargetId ?? null)}
              type="button"
            >
              Focus selection
            </button>
          </div>
        </div>

        <ReactFlow
          nodes={layout.nodes}
          edges={layout.edges}
          nodeTypes={nodeTypes}
          fitView
          fitViewOptions={{ padding: 0.16 }}
          nodesDraggable={false}
          nodesConnectable={false}
          onNodeClick={(_event: ReactMouseEvent, node: Node) => setSelectedId(node.id)}
          onNodeDoubleClick={(_event: ReactMouseEvent, node: Node) => {
            const group = groups?.nodes[node.id];
            if (group && group.children.length > 0 && group.type !== 'theme') {
              focusGroup(group.id);
              return;
            }
            const targetId = node.type === 'theme-container'
              ? node.id
              : resolveRoot(node.id, layout.parentById);
            focusGroup(targetId);
          }}
        >
          <Background variant={BackgroundVariant.Dots} gap={28} size={1.2} color="rgba(31, 27, 21, 0.14)" />
          <Controls showInteractive={false} />
        </ReactFlow>

        {selectedGroup ? (
          <aside className="detail-panel">
            <div className="detail-header">
              <div>
                <div className="detail-title">{selectedGroup.name}</div>
                <div className="detail-subtitle">{selectedGroup.type}</div>
              </div>
              {selectedGroup.type === 'theme' ? (
                <button
                  className="pill-button pill-button--ghost"
                  onClick={() => focusGroup(selectedGroup.id)}
                  type="button"
                >
                  Drill down
                </button>
              ) : focusTargetId ? (
                <button
                  className="pill-button pill-button--ghost"
                  onClick={() => focusGroup(focusTargetId)}
                  type="button"
                >
                  Drill down
                </button>
              ) : null}
            </div>
            <div className="detail-section">
              <div className="detail-label">Summary</div>
              <p>
                {selectedGroup.summary || selectedGroup.description ||
                  'Summaries will appear after Phase 3 enrichment.'}
              </p>
            </div>
            {selectedParent ? (
              <div className="detail-section">
                <div className="detail-label">Theme</div>
                <div className="detail-pill">{groups?.nodes[selectedParent]?.name ?? selectedParent}</div>
              </div>
            ) : null}
            <div className="detail-section">
              <div className="detail-label">
                {selectedGroup.type === 'theme'
                  ? 'Components'
                  : selectedGroup.type === 'component'
                    ? 'Modules'
                    : 'Children'}
              </div>
              <div className="detail-list">
                {(selectedGroup.children ?? []).slice(0, 8).map((childId) => (
                  <span key={childId} className="detail-pill">
                    {groups?.nodes[childId]?.name ?? childId}
                  </span>
                ))}
                {selectedGroup.children.length === 0 ? (
                  <span className="detail-empty">No components listed.</span>
                ) : null}
              </div>
            </div>
          </aside>
        ) : null}
      </div>
    </div>
  );
}
