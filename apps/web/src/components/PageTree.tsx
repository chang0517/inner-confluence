import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, pagePath } from '../api';

interface Node {
  id: string;
  title: string;
  has_children: boolean;
}

function TreeLevel({ spaceKey, parentId, activeId, ancestors }: { spaceKey: string; parentId?: string; activeId?: string; ancestors: string[] }) {
  const [nodes, setNodes] = useState<Node[] | null>(null);
  useEffect(() => {
    api.get<Node[]>(`/api/spaces/${spaceKey}/tree${parentId ? `?parentId=${parentId}` : ''}`).then(setNodes).catch(() => setNodes([]));
  }, [spaceKey, parentId]);
  if (!nodes) return <div className="tree-loading">…</div>;
  return (
    <ul className="tree">
      {nodes.map((n) => (
        <TreeItem key={n.id} node={n} spaceKey={spaceKey} activeId={activeId} ancestors={ancestors} />
      ))}
    </ul>
  );
}

function TreeItem({ node, spaceKey, activeId, ancestors }: { node: Node; spaceKey: string; activeId?: string; ancestors: string[] }) {
  const [open, setOpen] = useState(ancestors.includes(node.id));
  useEffect(() => {
    if (ancestors.includes(node.id)) setOpen(true);
  }, [ancestors, node.id]);
  return (
    <li>
      <div className={`tree-row${node.id === activeId ? ' active' : ''}`}>
        {node.has_children ? (
          <button className="twisty" onClick={() => setOpen(!open)} aria-label={open ? '접기' : '펼치기'}>
            {open ? '▾' : '▸'}
          </button>
        ) : (
          <span className="twisty" />
        )}
        <Link to={pagePath(spaceKey, node.id)}>{node.title}</Link>
      </div>
      {open && node.has_children && <TreeLevel spaceKey={spaceKey} parentId={node.id} activeId={activeId} ancestors={ancestors} />}
    </li>
  );
}

export function SpaceSidebar({ spaceKey, ancestors = [] }: { spaceKey: string; ancestors?: string[] }) {
  const { id } = useParams();
  const [space, setSpace] = useState<any>(null);
  useEffect(() => {
    api.get(`/api/spaces/${spaceKey}`).then(setSpace).catch(() => {});
  }, [spaceKey]);
  return (
    <aside className="sidebar">
      <div className="space-name">
        <Link to={`/spaces/${spaceKey}`}>{space?.name ?? spaceKey}</Link>
      </div>
      <div className="sidebar-actions">
        <Link to={`/spaces/${spaceKey}/new`} className="btn small">+ 페이지 만들기</Link>
        {space?.rank >= 4 && <Link to={`/spaces/${spaceKey}/settings`} className="btn small ghost">공간 설정</Link>}
      </div>
      <TreeLevel spaceKey={spaceKey} activeId={id} ancestors={ancestors} />
    </aside>
  );
}
