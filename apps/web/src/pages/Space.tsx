import { useEffect, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { api, pagePath } from '../api';
import { SpaceSidebar } from '../components/PageTree';

export function SpacePage() {
  const { key } = useParams();
  const [space, setSpace] = useState<any>(undefined);
  useEffect(() => {
    api.get(`/api/spaces/${key}`).then(setSpace).catch(() => setSpace(null));
  }, [key]);
  if (space === undefined) return <div className="loading">불러오는 중…</div>;
  if (space === null) return <div className="empty">공간을 찾을 수 없습니다.</div>;
  if (space.homepage_id) return <Navigate to={pagePath(space.key, space.homepage_id)} replace />;
  return (
    <div className="with-sidebar">
      <SpaceSidebar spaceKey={space.key} />
      <main className="content">
        <h1>{space.name}</h1>
        <p className="muted">{space.description}</p>
        <p>
          아직 홈 페이지가 없습니다. <Link to={`/spaces/${space.key}/new`}>첫 페이지 만들기</Link>
        </p>
      </main>
    </div>
  );
}
