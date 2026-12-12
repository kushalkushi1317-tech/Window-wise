import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

interface QrCodeViewProps {
  value: string;
  size?: number;
  label?: string;
}

export function QrCodeView({ value, size = 148, label = 'Pairing QR Code' }: QrCodeViewProps) {
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(value, {
      width: size,
      margin: 1,
      color: {
        dark: '#0F172A',
        light: '#FFFFFF',
      },
    })
      .then((url) => {
        if (active) {
          setDataUrl(url);
          setError(null);
        }
      })
      .catch(() => {
        if (active) {
          setError('QR unavailable');
        }
      });
    return () => {
      active = false;
    };
  }, [value, size]);

  if (error || !dataUrl) {
    return (
      <div
        className="flex items-center justify-center border border-slate-200 rounded-lg bg-slate-50 text-xs text-slate-500 font-mono"
        style={{ width: size, height: size }}
      >
        {error ?? 'Generating QR...'}
      </div>
    );
  }

  return (
    <img
      src={dataUrl}
      width={size}
      height={size}
      alt={label}
      referrerPolicy="no-referrer"
      className="rounded-lg border border-slate-200 bg-white p-1.5"
    />
  );
}
