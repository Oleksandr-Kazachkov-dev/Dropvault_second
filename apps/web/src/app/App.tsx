import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { Route, Routes } from 'react-router-dom';
import { setUnauthorizedHandler } from '../api/client';
import { Button, EmptyView, Page } from '../ui';
import { CatalogPage } from '../pages/CatalogPage';
import { LoginPage } from '../pages/LoginPage';
import { RequireAuth } from './RequireAuth';
import { Shell } from './Shell';

function NotFound() {
  return (
    <Page width="sm">
      <EmptyView title="Page not found" hint="That address does not lead anywhere." action={<Button to="/">Back to the catalog</Button>} />
    </Page>
  );
}

export function App() {
  const client = useQueryClient();

  // A 401 from any call means the session ended: forget the user, and RequireAuth sends them to sign in.
  useEffect(() => {
    setUnauthorizedHandler(() => client.setQueryData(['me'], null));
    return () => setUnauthorizedHandler(undefined);
  }, [client]);

  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route element={<RequireAuth />}>
        <Route element={<Shell />}>
          <Route index element={<CatalogPage />} />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Route>
    </Routes>
  );
}
