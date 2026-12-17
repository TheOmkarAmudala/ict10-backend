// The backend this tester calls by default. Override at build time with VITE_API_BASE,
// or at any time in the app's "Server" box (saved in the browser).
export const DEFAULT_BASE = import.meta.env.VITE_API_BASE || 'https://ict10-backend.onrender.com';
export const LOCAL_BASE = 'http://localhost:4000';
