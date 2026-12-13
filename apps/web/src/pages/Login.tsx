import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { useSession } from '../App';

export function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const { refresh } = useSession();
  const nav = useNavigate();
  return (
    <div className="login">
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setError('');
          try {
            await api.post('/api/auth/login', { email, password });
            await refresh();
            nav('/');
          } catch (err: any) {
            setError(err.message);
          }
        }}
      >
        <h1>📘 Inner Confluence</h1>
        <label>
          이메일
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus required />
        </label>
        <label>
          비밀번호
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {error && <div className="error">{error}</div>}
        <button className="btn primary" type="submit">로그인</button>
      </form>
    </div>
  );
}
