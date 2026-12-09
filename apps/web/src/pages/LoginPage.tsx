import { useState, type FormEvent } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { messageOf } from '../api/client';
import { useLogin, useMe } from '../api/hooks';
import { Button, Heading, Notice, Page, Panel, Stack, Text, TextInput } from '../ui';

/** Only same-site paths are accepted as the place to go after signing in; anything else falls back to the catalog. */
function safeNext(value: string | null): string {
  return value !== null && value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/\\') ? value : '/';
}

export function LoginPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const me = useMe();
  const login = useLogin();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const next = safeNext(params.get('next'));

  if (me.data) return <Navigate to={next} replace />;

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (login.isPending) return;
    login.mutate({ username: username.trim(), password }, { onSuccess: () => navigate(next, { replace: true }) });
  };

  return (
    <Page width="sm">
      <Stack gap={3}>
        <Stack gap={0.5}>
          <Heading>Sign in to DropVault</Heading>
          <Text muted>Limited drops of in-game offers. Sign in to reserve and buy.</Text>
        </Stack>
        <Panel>
          <form onSubmit={submit} noValidate>
            <Stack gap={2}>
              <TextInput label="Username" name="username" value={username} onChange={setUsername} autoComplete="username" autoFocus required />
              <TextInput label="Password" name="password" type="password" value={password} onChange={setPassword} autoComplete="current-password" required />
              {login.isError ? <Notice tone="error">{messageOf(login.error)}</Notice> : null}
              <Button type="submit" busy={login.isPending} disabled={username.trim() === '' || password === ''} fullWidth>
                Sign in
              </Button>
              <Text muted small>Demo accounts are listed in the README.</Text>
            </Stack>
          </form>
        </Panel>
      </Stack>
    </Page>
  );
}
