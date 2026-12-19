// The backend's OpenAPI document: the live copy from the server, with the bundled copy as a fallback.
import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { getBase } from './api.js';
import { groupByTag, listOperations } from './spec.js';

const SpecContext = createContext(null);

export function SpecProvider({ children, loadBundled = () => import('../spec/openapi.json').then((m) => m.default) }) {
  const [spec, setSpec] = useState(null);
  const [source, setSource] = useState('');
  useEffect(() => {
    let live = true;
    loadBundled().then((s) => { if (live) { setSpec((cur) => cur || s); setSource((cur) => cur || 'bundled'); } }).catch(() => {});
    fetch(`${getBase()}/api/openapi.json`).then((r) => (r.ok ? r.json() : null)).then((s) => { if (live && s?.paths) { setSpec(s); setSource('live'); } }).catch(() => {});
    return () => { live = false; };
  }, [loadBundled]);
  const value = useMemo(() => {
    const ops = spec ? listOperations(spec) : [];
    return { spec, source, ops, groups: groupByTag(ops) };
  }, [spec, source]);
  return <SpecContext.Provider value={value}>{children}</SpecContext.Provider>;
}

export function useSpec() { return useContext(SpecContext); }
