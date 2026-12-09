import { useEffect, useRef } from 'react';
import { useParams } from 'react-router-dom';
import { messageOf } from '../api/client';
import { useClaimGift } from '../api/hooks';
import type { Purchase } from '../api/types';
import { Button, formatInstant, formatMoney, Heading, LoadingView, Notice, Page, Panel, ReceiptQr, Stack, Text } from '../ui';

function ClaimedGift({ purchase }: { purchase: Purchase }) {
  return (
    <Stack gap={2}>
      <Notice tone="success">The gift is yours.</Notice>
      <Stack gap={0.5}>
        <Text>{purchase.offer.name} ({purchase.offer.game}) x {purchase.quantity}</Text>
        {purchase.serials.length > 0 ? <Text small muted>Serials {purchase.serials.join(', ')}</Text> : null}
        <Text>{purchase.giftFrom ? `Gift from ${purchase.giftFrom}` : 'Gift'}</Text>
        <Text small muted>{formatMoney(purchase.amountCents)} - {formatInstant(purchase.createdAt)}</Text>
      </Stack>
      {purchase.receiptId ? (
        <Stack gap={1} align="flex-start">
          <ReceiptQr receiptId={purchase.receiptId} />
          <Text small muted>Receipt ID</Text>
          <Text mono>{purchase.receiptId}</Text>
        </Stack>
      ) : null}
      <Stack direction="row"><Button to="/purchases">My purchases</Button></Stack>
    </Stack>
  );
}

/**
 * Opens a one-time gift link. The first visit by the signed-in recipient claims the gift; opening it again, as anyone
 * else, or after it expires, shows why not. The server decides every outcome.
 */
export function ClaimGiftPage() {
  const { token = '' } = useParams();
  const claim = useClaimGift();
  const { mutate } = claim;
  // One claim per visit: a repeated effect run (a remount in development) must not spend the link twice.
  const started = useRef<string | null>(null);

  useEffect(() => {
    if (started.current === token) return;
    started.current = token;
    mutate(token);
  }, [token, mutate]);

  return (
    <Page width="sm">
      <Stack gap={3}>
        <Heading level={1}>Gift</Heading>
        <Panel>
          {claim.isSuccess ? (
            <ClaimedGift purchase={claim.data.purchase} />
          ) : claim.isError ? (
            <Stack gap={2}>
              <Notice tone="error">{messageOf(claim.error)}</Notice>
              <Stack direction="row"><Button variant="secondary" to="/">Back to the catalog</Button></Stack>
            </Stack>
          ) : (
            <LoadingView label="Opening your gift" />
          )}
        </Panel>
      </Stack>
    </Page>
  );
}
