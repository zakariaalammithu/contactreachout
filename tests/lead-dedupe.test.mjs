import { describe, expect, it } from 'vitest';
import { getExistingLeadDedupeKeys } from '../src/lib/services/lead-dedupe';

class MemoryStorage {
  constructor(seed = {}) {
    this.values = new Map(Object.entries(seed));
  }
  getItem(key) { return this.values.get(key) ?? null; }
}

describe('getExistingLeadDedupeKeys', () => {
  it('falls back to domain alone when a lead has no email or name', () => {
    const storage = new MemoryStorage({
      user_imported_leads: JSON.stringify([
        { id: '1', domain: 'Acme.com' },
        { id: '2', domain: 'beta.io' },
        { id: '3', domain: '' },
      ]),
    });
    const keys = getExistingLeadDedupeKeys(storage);
    expect(keys.has('acme.com')).toBe(true);
    expect(keys.has('beta.io')).toBe(true);
    expect(keys.size).toBe(2);
  });

  it('keys by domain + email when an email is present', () => {
    const storage = new MemoryStorage({
      user_imported_leads: JSON.stringify([
        { id: '1', domain: 'acme.com', email: 'Jane@Acme.com' },
      ]),
    });
    const keys = getExistingLeadDedupeKeys(storage);
    expect(keys.has('acme.com::jane@acme.com')).toBe(true);
    expect(keys.size).toBe(1);
  });

  it('keys by domain + name when no email is present', () => {
    const storage = new MemoryStorage({
      user_imported_leads: JSON.stringify([
        { id: '1', domain: 'acme.com', firstName: 'Jane', lastName: 'Doe' },
      ]),
    });
    const keys = getExistingLeadDedupeKeys(storage);
    expect(keys.has('acme.com::jane doe')).toBe(true);
  });

  it('gives two different contacts at the same domain two different keys', () => {
    const storage = new MemoryStorage({
      user_imported_leads: JSON.stringify([
        { id: '1', domain: 'acme.com', first_name: 'Jane', last_name: 'Doe' },
        { id: '2', domain: 'acme.com', first_name: 'John', last_name: 'Smith' },
      ]),
    });
    const keys = getExistingLeadDedupeKeys(storage);
    expect(keys.size).toBe(2);
  });

  it('returns an empty set when storage is empty or missing', () => {
    expect(getExistingLeadDedupeKeys(new MemoryStorage()).size).toBe(0);
  });

  it('is defensive against corrupted JSON', () => {
    const storage = new MemoryStorage({ user_imported_leads: '{not json' });
    expect(getExistingLeadDedupeKeys(storage).size).toBe(0);
  });

  it('is defensive against a non-array payload', () => {
    const storage = new MemoryStorage({ user_imported_leads: JSON.stringify({ not: 'an array' }) });
    expect(getExistingLeadDedupeKeys(storage).size).toBe(0);
  });

  it('is defensive against a storage that throws on getItem', () => {
    const storage = { getItem() { throw new Error('boom'); } };
    expect(getExistingLeadDedupeKeys(storage).size).toBe(0);
  });
});
