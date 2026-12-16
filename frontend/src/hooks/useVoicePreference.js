import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * "Act on my voice without asking first": this person's own setting, kept by
 * the server with their account (GET / PUT /api/preferences `actOnVoice`).
 * On unless the server says exactly `false`. What the server answers is read
 * as untrusted input: only that one boolean is taken.
 *
 *   { known, on, busy, failed, set(value) }
 *
 * `known`: the server was asked and answered (nothing is shown before).
 * `set` resolves when the server took the change; when it did not, the value
 * stays where it was and `failed` is true until the next try.
 */
export function useVoicePreference(signedIn) {
  const [known, setKnown] = useState(false);
  const [on, setOn] = useState(true);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const busyRef = useRef(false);

  useEffect(() => {
    if (!signedIn) {
      setKnown(false);
      return undefined;
    }
    let current = true;
    (async () => {
      try {
        const res = await fetch('/api/preferences', { credentials: 'include' });
        if (!res.ok) return;
        const data = await res.json().catch(() => null);
        if (!current) return;
        setOn(data?.actOnVoice !== false);
        setKnown(true);
      } catch {
        // Not known: the switch is not shown
      }
    })();
    return () => { current = false; };
  }, [signedIn]);

  const set = useCallback(async (value) => {
    if (busyRef.current || typeof value !== 'boolean') return;
    busyRef.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const res = await fetch('/api/preferences', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ actOnVoice: value }),
      });
      const data = res.ok ? await res.json().catch(() => null) : null;
      if (data !== null && typeof data === 'object' && typeof data.actOnVoice === 'boolean') setOn(data.actOnVoice);
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, []);

  return {
    known, on, busy, failed, set,
  };
}
