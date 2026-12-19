import { useEffect, useState } from 'react';

export function readStored(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/** useState that survives a page reload. */
export function useStored(key, initial) {
  const [value, setValue] = useState(() => readStored(key, initial));
  useEffect(() => {
    if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  }, [key, value]);
  return [value, setValue];
}
