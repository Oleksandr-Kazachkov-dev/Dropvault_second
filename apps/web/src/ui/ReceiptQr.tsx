import Box from '@mui/material/Box';
import { QRCodeSVG } from 'qrcode.react';

/** The QR code of a receipt id. The code carries only the id: a scanner gets the same string that is printed beside it. */
export function ReceiptQr({ receiptId, size = 192 }: { receiptId: string; size?: number }) {
  return (
    // QR readers need dark modules on a light ground, so the code sits on white whatever the theme is.
    <Box sx={{ bgcolor: '#ffffff', p: 1.5, borderRadius: 1, display: 'inline-block', lineHeight: 0 }}>
      <QRCodeSVG value={receiptId} size={size} bgColor="#ffffff" fgColor="#000000" level="M" role="img" aria-label={`QR code of receipt ${receiptId}`} />
    </Box>
  );
}
