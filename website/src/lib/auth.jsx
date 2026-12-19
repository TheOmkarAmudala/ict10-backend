// Who is signed in. The session (token and user) is kept in the browser and shared by every page.
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { post, readSession, writeSession } from './api.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [session, setSession] = useState(readSession);
  useEffect(() => {
    const sync = () => setSession(readSession());
    const expire = () => { writeSession(null); };
    window.addEventListener('ict10-session', sync);
    window.addEventListener('ict10-unauthorised', expire);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('ict10-session', sync);
      window.removeEventListener('ict10-unauthorised', expire);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const signIn = useCallback((token, user) => writeSession({ token, user }), []);
  const signOut = useCallback(() => writeSession(null), []);
  const signOutEverywhere = useCallback(async () => {
    try { await post('/auth/logout'); } catch { /* the token may already be gone */ }
    writeSession(null);
  }, []);
  const updateUser = useCallback((user) => { const s = readSession(); if (s) writeSession({ ...s, user: { ...s.user, ...user } }); }, []);

  const value = useMemo(() => {
    const roles = session?.user?.roles || [];
    const has = (...r) => roles.includes('super_admin') || r.some((x) => roles.includes(x));
    return { session, user: session?.user || null, token: session?.token || null, roles, has, signIn, signOut, signOutEverywhere, updateUser };
  }, [session, signIn, signOut, signOutEverywhere, updateUser]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const v = useContext(AuthContext);
  if (!v) throw new Error('useAuth must be used inside AuthProvider');
  return v;
}
