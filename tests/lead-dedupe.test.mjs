import { describe, expect, it } from 'vitest';
import { getExistingLeadDomains } from '../src/lib/services/lead-dedupe';

class MemoryStorage {
  constructor(seed = {}) {
    this.values = new Map(Object.entries(seed));
  }
  getItem(key) { return this.values.get(key) ?? null; }
}

describe('getExistingLeadDomains', () => {
  it('collects normalized domains from stored leads', () => {
    const storage = new MemoryStorage({
      user_imported_leads: JSON.stringify([
        { id: '1', domain: 'Acme.com' },
        { id: '2', domain: 'beta.io' },
        { id: '3', domain: '' },
      ]),
    });
    const domains = getExistingLeadDomains(storage);
    expect(domains.has('acme.com')).toBe(true);
    expect(domains.has('beta.io')).toBe(true);
    expect(domains.size).toBe(2);
  });

  it('returns an empty set when storage is empty or missing', () => {
    expect(getExistingLeadDomains(new MemoryStorage()).size).toBe(0);
  });

  it('is defensive against corrupted JSON', () => {
    const storage = new MemoryStorage({ user_imported_leads: '{not json' });
    expect(getExistingLeadDomains(storage).size).toBe(0);
  });

  it('is defensive against a non-array payload', () => {
    const storage = new MemoryStorage({ user_imported_leads: JSON.stringify({ not: 'an array' }) });
    expect(getExistingLeadDomains(storage).size).toBe(0);
  });

  it('is defensive against a storage that throws on getItem', () => {
    const storage = { getItem() { throw new Error('boom'); } };
    expect(getExistingLeadDomains(storage).size).toBe(0);
  });
});
