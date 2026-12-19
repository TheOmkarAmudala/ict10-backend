import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider } from '../lib/auth.jsx';
import { SpecProvider } from '../lib/spec-context.jsx';
import { AppRoutes } from '../App.jsx';
import spec from '../spec/openapi.json';

export const loadSpec = () => Promise.resolve(spec);

export function renderAt(path, { base, session } = {}) {
  if (base) localStorage.setItem('ict10.site.base', base);
  if (session) localStorage.setItem('ict10.site.session', JSON.stringify(session));
  return render(
    <AuthProvider>
      <SpecProvider loadBundled={loadSpec}>
        <MemoryRouter initialEntries={[path]}>
          <AppRoutes />
        </MemoryRouter>
      </SpecProvider>
    </AuthProvider>,
  );
}
