import React, { useState } from 'react';
import { api, ApiClientError } from '../api';
import { setSession } from '../auth';

export function LoginView() {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showPw, setShowPw] = useState(false);
  const [requestAdmin, setRequestAdmin] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = mode === 'login' ? await api.login(email, password) : await api.register(email, password, requestAdmin);
      setSession(res.token, res.user);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 409 && mode === 'register') {
        // Account already exists — switch to sign-in instead of dead-ending.
        setMode('login');
        setError('That email is already registered. Sign in instead.');
      } else {
        setError(err instanceof ApiClientError ? err.message : 'Something went wrong. Please try again.');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-shell">
      <form className="login-card" onSubmit={submit} aria-label="Sign in form">
        <div className="login-logo" aria-hidden="true">◈</div>
        <h1>IdeaGraph</h1>
        <p className="login-sub">Map ideas, connect thoughts, collaborate live.</p>

        <div className="seg" role="tablist" aria-label="Sign in or register">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            className={'seg-btn' + (mode === 'login' ? ' active' : '')}
            onClick={() => { setMode('login'); setError(null); }}
          >
            Sign in
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'register'}
            className={'seg-btn' + (mode === 'register' ? ' active' : '')}
            onClick={() => { setMode('register'); setError(null); }}
          >
            Register
          </button>
        </div>

        <label className="field">
          <span>Email</span>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email"
            required
            placeholder="you@example.com"
          />
        </label>

        <label className="field">
          <span>Password</span>
          <input
            type={showPw ? 'text' : 'password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            required
            minLength={8}
            placeholder={mode === 'register' ? 'At least 8 characters' : 'Your password'}
          />
        </label>

        <button className="btn btn-primary login-submit" type="submit" disabled={busy}>
          {busy ? (mode === 'login' ? 'Signing in…' : 'Creating account…') : mode === 'login' ? 'Sign in' : 'Create account'}
        </button>

        {mode === 'register' && (
          <label className="check-field">
            <input type="checkbox" checked={requestAdmin} onChange={(e) => setRequestAdmin(e.target.checked)} />
            <span>Request admin access for approval</span>
          </label>
        )}

        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <p className="login-hint">
          {mode === 'login'
            ? "New here? Use the Register tab to create an account."
            : "New accounts start as viewers. The first account in a fresh install becomes admin."}
        </p>
      </form>
    </div>
  );
}
