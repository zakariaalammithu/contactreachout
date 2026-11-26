/**
 * Canonical Company Name resolution for a lead (2026-11-26).
 *
 * One truth for "does this lead have a Company Name", shared by the
 * campaign editor's start check and the runner's skip check, so the two
 * can never disagree about a lead.
 *
 * The resolution mirrors `normalizeLead` in
 * src/app/campaigns/new/CampaignEditorClient.tsx exactly: direct
 * camelCase/snake_case fields first, then the import-mapping recovery
 * (a company carried only inside customFields under its original header
 * such as "Business" / "Organisation" / "Brand"), with domain-like
 * values rejected (a domain is not a company name). The key set mirrors
 * COMPANY_LIKE_KEYS in src/lib/services/import-service.ts — keep the
 * two in sync.
 */

const COMPANY_LIKE_KEYS = new Set([
  'company', 'companyname', 'organization', 'organisation',
  'business', 'businessname', 'brand', 'brandname', 'client', 'clientname',
]);

function findCompanyNameInCustomFields(customFields: Record<string, any>): string {
  if (!customFields || typeof customFields !== 'object') return '';
  for (const [key, val] of Object.entries(customFields)) {
    const normalizedKey = String(key).toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!COMPANY_LIKE_KEYS.has(normalizedKey)) continue;
    if (typeof val !== 'string' || !val.trim()) continue;
    const value = val.trim();
    if (/^(http|www\.)/i.test(value) || /\.(com|org|net|io|co)$/i.test(value)) continue;
    return value;
  }
  return '';
}

export function resolveLeadCompanyName(rawLead: any): string {
  if (!rawLead || typeof rawLead !== 'object') return '';
  const customFields = rawLead.customFields || rawLead.custom_fields || {};
  const candidates = [
    rawLead.companyName,
    rawLead.company_name,
    rawLead.company,
    rawLead['Company Name'],
    customFields.companyName,
    customFields.company_name,
    customFields.company,
    customFields['Company Name'],
  ];
  const direct = candidates.find((value) => typeof value === 'string' && value.trim());
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  return findCompanyNameInCustomFields(customFields);
}

export function hasCompanyName(rawLead: any): boolean {
  return resolveLeadCompanyName(rawLead).length > 0;
}
