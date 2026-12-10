import { describe } from 'vitest';
import type { Provider, SessionSummary } from './provider';
import { providerContract } from './provider-contract';

// The contract's clauses for a Provider that can't reply or start (#132): no Provider in the app is
// one yet, so a small read-only fake stands in, and those clauses run now rather than first in #133.

/** A read-only Provider over rows it holds; `change` adds one and tells every running watch at once. */
function readOnly() {
  const rows: SessionSummary[] = [
    { id: 'ro-1', provider: 'Read only', mark: 'RO', title: 'A session', project: null, lastActivity: 2, replying: false, preview: null, problem: null, canReply: false, canAnswer: false, claudeApp: false },
  ];
  const watchers = new Set<() => void>();
  const provider: Provider = {
    key: 'read-only',
    guardsResume: false,
    list: async () => [...rows].sort((a, b) => b.lastActivity - a.lastActivity),
    thread: async (id) => ({ items: [], earlier: false, problem: rows.some((row) => row.id === id) ? null : 'Gone' }),
    watch(onChange) {
      watchers.add(onChange);
      setTimeout(() => watchers.has(onChange) && onChange());
      return () => watchers.delete(onChange);
    },
  };
  const change = () => {
    rows.push({ ...rows[0], id: `ro-${rows.length + 1}`, lastActivity: rows.length + 2 });
    for (const onChange of watchers) onChange();
  };
  return { provider, change, pollMs: 0 };
}

describe('Provider contract: a Provider with no send or start', () => {
  providerContract(readOnly);
});
