import { useEffect, useState } from 'react';

/** Whether a stored value has the same basic shape as the default: a list for a list, an object for an object. */
const sameShape = (stored, initialValue) => {
  if (initialValue === null || initialValue === undefined) return true;
  if (Array.isArray(initialValue)) return Array.isArray(stored);
  if (typeof initialValue === 'object') return stored !== null && typeof stored === 'object' && !Array.isArray(stored);
  return typeof stored === typeof initialValue;
};

/**
 * State saved in localStorage. Saved data that can't be read, or whose shape doesn't match the
 * default (left by an older version, or edited by hand), is ignored: one bad value must not crash the
 * whole site, which is what happened when `nova:cart` held an object instead of a list.
 */
export function useLocalStorage(key, initialValue) {
  const [value, setValue] = useState(() => {
    try {
      const stored = localStorage.getItem(key);
      if (stored === null) return initialValue;
      const parsed = JSON.parse(stored);
      return sameShape(parsed, initialValue) ? parsed : initialValue;
    } catch {
      return initialValue;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* storage unavailable (private mode / quota) — keep in-memory state */
    }
  }, [key, value]);

  return [value, setValue];
}
