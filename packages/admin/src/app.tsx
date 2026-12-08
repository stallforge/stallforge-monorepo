import { Button } from 'admin-kit';
import { type FormEvent, useEffect, useState } from 'react';
import { ApiError, createApi } from './lib/api.ts';
import { loadConfig } from './lib/config.ts';
import { clearToken, getToken, setToken } from './lib/token-store.ts';

type SessionIdentity = {
  email: string;
  display_name?: string;
};

type AppState =
  | { kind: 'connecting' }
  | { kind: 'signed-out' }
  | { kind: 'signed-in'; email: string }
  | { kind: 'error'; message: string };

export function App() {
  const [state, setState] = useState<AppState>({ kind: 'connecting' });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [apiBase, setApiBase] = useState('');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const config = await loadConfig();
        if (cancelled) return;
        setApiBase(config.api_base);
        const api = createApi({ apiBase: config.api_base, getToken });
        const token = getToken();
        if (!token) {
          setState({ kind: 'signed-out' });
          return;
        }
        const session = await api.get<{ identity: SessionIdentity }>('/api/auth/session');
        if (cancelled) return;
        setState({ kind: 'signed-in', email: session.identity.email });
      } catch (error) {
        if (cancelled) return;
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
          clearToken();
          setState({ kind: 'signed-out' });
          return;
        }
        setState({
          kind: 'error',
          message: error instanceof Error ? error.message : 'Could not start the admin',
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function onSignIn(event: FormEvent) {
    event.preventDefault();
    setState({ kind: 'connecting' });
    try {
      const api = createApi({ apiBase, getToken });
      const result = await api.post<{ token: string; identity: SessionIdentity }>('/api/auth/sign-in', {
        email,
        password,
        mode: 'bearer',
      });
      setToken(result.token);
      setPassword('');
      setState({ kind: 'signed-in', email: result.identity.email });
    } catch (error) {
      setState({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Sign-in failed',
      });
    }
  }

  async function onSignOut() {
    try {
      const api = createApi({ apiBase, getToken });
      await api.post('/api/auth/sign-out');
    } catch {
      // Clear local state even when the network call fails.
    }
    clearToken();
    setState({ kind: 'signed-out' });
  }

  if (state.kind === 'connecting') {
    return <p>Connecting…</p>;
  }

  if (state.kind === 'error') {
    return (
      <div>
        <p>{state.message}</p>
        <button type="button" onClick={() => setState({ kind: 'signed-out' })}>
          Try again
        </button>
      </div>
    );
  }

  if (state.kind === 'signed-in') {
    return (
      <div>
        <p>Signed in as {state.email}</p>
        <button type="button" onClick={onSignOut}>
          Sign out
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={onSignIn}>
      <label>
        Email
        <input
          type="email"
          name="email"
          autoComplete="username"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          required
        />
      </label>
      <label>
        Password
        <input
          type="password"
          name="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          required
        />
      </label>
      <Button type="submit" variant="primary">
        Sign in
      </Button>
    </form>
  );
}
