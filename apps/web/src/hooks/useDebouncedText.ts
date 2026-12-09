import { useEffect, useRef, useState } from 'react';

const DEFAULT_DELAY_MS = 300;

/**
 * A text field that writes to the URL after the player pauses typing.
 * `urlValue` is the committed value. `format` turns it into the field's text, `parse` turns the field's text back
 * into the committed value. The field only follows the URL when the URL changed by itself (back button, clear
 * filters), never while its own text already commits to the same value, so a half-typed "12." is not rewritten.
 * `resetKey` forces the field back to the URL and drops a pending write (the Clear filters button bumps it).
 */
export function useDebouncedText(options: {
  urlValue: string;
  format: (urlValue: string) => string;
  parse: (text: string) => string;
  commit: (value: string) => void;
  resetKey?: number;
  delayMs?: number;
}): [string, (text: string) => void] {
  const { urlValue, format, parse, commit, resetKey = 0, delayMs = DEFAULT_DELAY_MS } = options;
  const [text, setText] = useState(() => format(urlValue));
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // The timer must call the commit of the render it fires in, not the one from the keystroke: that one holds
  // the URL as it was then, and writing from it would undo another field that committed in between.
  const latest = useRef({ text, parse, format, commit });
  latest.current = { text, parse, format, commit };

  useEffect(() => {
    const current = latest.current;
    if (current.parse(current.text) !== urlValue) {
      clearTimeout(timer.current);
      setText(current.format(urlValue));
    }
  }, [urlValue]);

  useEffect(() => {
    clearTimeout(timer.current);
    setText(latest.current.format(urlValue));
    // Only a reset request re-reads the URL here; urlValue changes are handled above.
  }, [resetKey]);

  useEffect(() => () => clearTimeout(timer.current), []);

  const onChange = (next: string): void => {
    setText(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => latest.current.commit(latest.current.parse(next)), delayMs);
  };
  return [text, onChange];
}
