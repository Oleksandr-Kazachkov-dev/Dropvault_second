import { useEffect, useRef, useState } from 'react';

export interface CountdownProps {
  /** The instant the countdown runs to, as an ISO string from the server. */
  targetIso: string;
  /** Server time minus browser time, measured when the data arrived. The countdown follows the server's clock, not the browser's. */
  skewMs: number;
  /** Called once when the target is reached. */
  onElapsed?: () => void;
  prefix?: string;
}

/** Remaining time as `1d 02:03:04`, `02:03:04` or `03:04`. */
export function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const two = (n: number): string => String(n).padStart(2, '0');
  if (days > 0) return `${days}d ${two(hours)}:${two(minutes)}:${two(seconds)}`;
  if (hours > 0) return `${two(hours)}:${two(minutes)}:${two(seconds)}`;
  return `${two(minutes)}:${two(seconds)}`;
}

/** Ticks once a second with one interval, cleaned up on unmount. */
export function Countdown({ targetIso, skewMs, onElapsed, prefix }: CountdownProps) {
  const target = Date.parse(targetIso);
  const remaining = (): number => target - (Date.now() + skewMs);
  const [ms, setMs] = useState(remaining);
  const elapsedCallback = useRef(onElapsed);
  elapsedCallback.current = onElapsed;
  // Once per target: a refetch changes skewMs and re-runs the effect, and must not call onElapsed again.
  const firedFor = useRef<number | null>(null);

  useEffect(() => {
    const tick = (): void => {
      const left = target - (Date.now() + skewMs);
      setMs(left);
      if (left <= 0 && firedFor.current !== target) {
        firedFor.current = target;
        elapsedCallback.current?.();
      }
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [target, skewMs]);

  return (
    <span style={{ fontVariantNumeric: 'tabular-nums' }} role="timer" aria-label={`${prefix ?? ''} ${formatRemaining(ms)}`.trim()}>
      {prefix ? `${prefix} ` : ''}
      {formatRemaining(ms)}
    </span>
  );
}
