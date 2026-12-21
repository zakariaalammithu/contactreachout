/**
 * Collects the normalized domains of leads already saved in
 * localStorage ("user_imported_leads"), so a repeat import of the same
 * company does not create a second duplicate lead.
 *
 * processImportRows() (import-service.ts) already accepts an
 * existingDomains set for exactly this purpose and dedupes against it —
 * every caller was just passing an empty set, so only duplicates within
 * a single file were ever caught, never duplicates across two imports.
 */
export function getExistingLeadDomains(storage: Pick<Storage, 'getItem'>): Set<string> {
  const domains = new Set<string>();
  let raw: string | null;
  try {
    raw = storage.getItem('user_imported_leads');
  } catch {
    return domains;
  }
  if (!raw) return domains;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Corrupted storage must never block a fresh import.
    return domains;
  }
  if (!Array.isArray(parsed)) return domains;

  for (const lead of parsed) {
    if (!lead || typeof lead !== 'object') continue;
    const domain = String((lead as any).domain || '').trim().toLowerCase();
    if (domain) domains.add(domain);
  }
  return domains;
}
