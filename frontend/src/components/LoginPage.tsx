import React, { useEffect, useState } from 'react';
import { Video } from 'lucide-react';

import { authLogin, completeSetup, getSetupStatus, setAuthToken } from '../api';
import { useI18n } from '../i18n';
import { ThemeSwitcher } from './ThemeSwitcher';

type Mode = 'loading' | 'login' | 'setup';

export function LoginPage({ onLogin }: { onLogin: () => void }) {
  const { language, t, toggleLanguage } = useI18n();
  const [mode, setMode] = useState<Mode>('loading');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getSetupStatus()
      .then((needsSetup) => {
        if (!cancelled) setMode(needsSetup ? 'setup' : 'login');
      })
      .catch(() => {
        if (!cancelled) setMode('login');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username || !password) {
      setError(t('auth.required'));
      return;
    }

    if (mode === 'setup') {
      if (username.trim().length < 3) {
        setError(t('auth.usernameLength'));
        return;
      }
      if (password.length < 8) {
        setError(t('auth.passwordLength'));
        return;
      }
      if (password !== confirmPassword) {
        setError(t('auth.passwordMismatch'));
        return;
      }
    }

    setLoading(true);
    setError('');

    try {
      const token =
        mode === 'setup'
          ? await completeSetup(username.trim(), password)
          : await authLogin(username, password);
      setAuthToken(token);
      onLogin();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('auth.invalidCredentials'));
    } finally {
      setLoading(false);
    }
  };

  const isSetup = mode === 'setup';

  return (
    <div className="login-wrapper">
      <div className="login-utility-bar">
        <ThemeSwitcher />
        <button
          type="button"
          className="btn btn-outline header-action language-action"
          onClick={toggleLanguage}
          aria-label={t('nav.changeLanguage')}
        >
          {language.toUpperCase()}
        </button>
      </div>

      <div className="login-card page-transition">
        <div className="login-header-group">
          <div className="brand-icon login-brand-icon">
            <Video size={24} />
          </div>
          <h1 className="text-lg font-semibold text-zinc-100" style={{ margin: 0 }}>
            {t('app.name')}
          </h1>
          <p className="text-xs text-zinc-400" style={{ margin: 0 }}>
            {isSetup ? t('auth.firstSetup') : t('auth.secureAccess')}
          </p>
        </div>

        {mode === 'loading' ? (
          <div className="skeleton-stack">
            <div className="skeleton-row" />
            <div className="skeleton-row" />
            <p className="text-xs text-zinc-500 text-center">{t('auth.loading')}</p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="login-form">
            <div className="form-group">
              <label className="form-label" htmlFor="login-username">
                {t('auth.username')}
              </label>
              <input
                id="login-username"
                type="text"
                className="form-input"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder={t('auth.usernamePlaceholder')}
                autoComplete="username"
                autoFocus
                disabled={loading}
              />
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="login-password">
                {t('auth.password')}
              </label>
              <input
                id="login-password"
                type="password"
                className="form-input"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={isSetup ? t('auth.passwordHint') : t('auth.passwordPlaceholder')}
                autoComplete={isSetup ? 'new-password' : 'current-password'}
                disabled={loading}
              />
            </div>

            {isSetup && (
              <div className="form-group">
                <label className="form-label" htmlFor="login-confirm-password">
                  {t('auth.confirmPassword')}
                </label>
                <input
                  id="login-confirm-password"
                  type="password"
                  className="form-input"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder={t('auth.repeatPassword')}
                  autoComplete="new-password"
                  disabled={loading}
                />
              </div>
            )}

            {error && (
              <div className="form-alert-error" role="alert">
                {error}
              </div>
            )}

            <button
              type="submit"
              className="btn btn-primary w-full justify-center"
              disabled={loading}
            >
              {loading
                ? isSetup
                  ? t('auth.creatingAccount')
                  : t('auth.signingIn')
                : isSetup
                  ? t('auth.createAccount')
                  : t('auth.signIn')}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
