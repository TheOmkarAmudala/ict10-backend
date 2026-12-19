// The ICT10 backend this site talks to. Override at build time with VITE_API_BASE,
// or at any time on the Self-test page (saved in the browser).
export const DEFAULT_BASE = import.meta.env.VITE_API_BASE || 'https://ict10-backend.onrender.com';
export const API_PREFIX = '/api/v1';
