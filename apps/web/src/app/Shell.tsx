import { Outlet } from 'react-router-dom';
import { useLogout, useMe } from '../api/hooks';
import { Button, Main, NavItem, Text, TopBar } from '../ui';

/** The frame around every signed-in page: navigation for this user, who they are, and sign out. */
export function Shell() {
  const me = useMe();
  const logout = useLogout();
  const user = me.data;

  return (
    <>
      <TopBar
        brand="DropVault"
        nav={
          <>
            <NavItem to="/" end>
              Catalog
            </NavItem>
            {user?.role === 'player' ? <NavItem to="/purchases">My purchases</NavItem> : null}
            {user?.role === 'admin' ? (
              <>
                <NavItem to="/admin" end>Drops</NavItem>
                <NavItem to="/admin/payments">Orders and payments</NavItem>
              </>
            ) : null}
          </>
        }
        actions={
          <>
            {logout.isError ? <Text small>Could not sign out. Try again.</Text> : null}
            {user ? <Text muted small>Signed in as {user.username}</Text> : null}
            <Button variant="secondary" busy={logout.isPending} onClick={() => logout.mutate()}>
              Sign out
            </Button>
          </>
        }
      />
      <Main>
        <Outlet />
      </Main>
    </>
  );
}
