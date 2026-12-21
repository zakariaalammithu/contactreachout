import { buildLeadDedupeKey } from './import-service';

/**
 * Collects the dedupe keys (domain + contact identity, see
 * buildLeadDedupeKey) of leads already saved in localStorage
 * ("user_imported_leads"), so a repeat import of the same contact does
 * not create a second duplicate lead — while a different contact at
 * the same company still imports normally.
 *
 * processImportRows() (import-service.ts) already accepts an
 * existingDomains set for exactly this purpose and dedupes against it —
 * every caller was just passing an empty set, so only duplicates within
 * a single file were ever caught, never duplicates across two imports.
 */
export function getExistingLeadDedupeKeys(storage: Pick<Storage, 'getItem'>): Set<string> {
  const keys = new Set<string>();
  let raw: string | null;
  try {
    raw = storage.getItem('user_imported_leads');
  } catch {
    return keys;
  }
  if (!raw) return keys;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Corrupted storage must never block a fresh import.
    return keys;
  }
  if (!Array.isArray(parsed)) return keys;

  for (const lead of parsed) {
    if (!lead || typeof lead !== 'object') continue;
    const l = lead as any;
    const key = buildLeadDedupeKey(l.domain, l.email, l.firstName ?? l.first_name, l.lastName ?? l.last_name);
    if (key) keys.add(key);
  }
  return keys;
}
