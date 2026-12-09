import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { messageOf } from '../api/client';
import { useMe } from '../api/hooks';
import type { Role } from '../api/types';
import { ErrorView, LoadingView, Page } from '../ui';

/** Renders the nested routes for a signed-in user; sends everyone else to the login page and back afterwards. */
export function RequireAuth({ role }: { role?: Role }) {
  const me = useMe();
  const location = useLocation();

  if (me.isPending) return <LoadingView label="Checking your session" />;
  if (me.isError) {
    return (
      <Page width="sm">
        <ErrorView message={messageOf(me.error)} onRetry={() => void me.refetch()} />
      </Page>
    );
  }
  if (!me.data) return <Navigate to={`/login?next=${encodeURIComponent(`${location.pathname}${location.search}`)}`} replace />;
  // The server checks the role on every call. This only keeps the wrong pages out of sight.
  if (role && me.data.role !== role) {
    return (
      <Page width="sm">
        <ErrorView message="You do not have access to this page." />
      </Page>
    );
  }
  return <Outlet />;
}
