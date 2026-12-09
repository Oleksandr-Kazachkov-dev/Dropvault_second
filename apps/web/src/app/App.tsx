import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { Route, Routes } from 'react-router-dom';
import { setUnauthorizedHandler } from '../api/client';
import { forgetUserData } from '../api/hooks';
import { Button, EmptyView, Page } from '../ui';
import { CatalogPage } from '../pages/CatalogPage';
import { CheckoutReturnPage } from '../pages/CheckoutReturnPage';
import { ClaimGiftPage } from '../pages/ClaimGiftPage';
import { LoginPage } from '../pages/LoginPage';
import { AdminDropsPage } from '../pages/admin/AdminDropsPage';
import { AdminPaymentsPage } from '../pages/admin/AdminPaymentsPage';
import { OfferPage } from '../pages/OfferPage';
import { PurchasesPage } from '../pages/PurchasesPage';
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
    setUnauthorizedHandler(() => {
      client.setQueryData(['me'], null);
      forgetUserData(client);
    });
    return () => setUnauthorizedHandler(undefined);
  }, [client]);

  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route element={<RequireAuth />}>
        <Route element={<Shell />}>
          <Route index element={<CatalogPage />} />
          <Route path="offers/:id" element={<OfferPage />} />
          <Route path="checkout/return" element={<CheckoutReturnPage />} />
          <Route path="purchases" element={<PurchasesPage />} />
          <Route path="claim/:token" element={<ClaimGiftPage />} />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Route>
      {/* Hidden from players here, and refused for them by the server on every /admin call. */}
      <Route element={<RequireAuth role="admin" />}>
        <Route element={<Shell />}>
          <Route path="admin" element={<AdminDropsPage />} />
          <Route path="admin/payments" element={<AdminPaymentsPage />} />
        </Route>
      </Route>
    </Routes>
  );
}
