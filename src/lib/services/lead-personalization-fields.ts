/**
 * Merges a lead's first-class profile/personalization columns into its
 * custom_fields bag before the campaign runner sends the lead to
 * /api/campaigns/process.
 *
 * import-service.ts (NormalizedLead) keeps title, both LinkedIn URLs and
 * the 4 AI personalization columns (personalizedOpeningLine /
 * problemParagraph / pitch / cta) as first-class lead properties, not
 * inside custom_fields. The orchestrator's leadContext only forwards
 * lead.custom_fields to the template engine
 * (src/lib/services/outreach-orchestrator.ts), so without this merge
 * those columns never reached a rendered message even though
 * template-engine.ts already resolves {{pitch}}, {{cta}}, {{title}},
 * etc. from custom_fields. An existing custom_fields value for the same
 * key is never overwritten.
 */
const PERSONALIZATION_SOURCE_KEYS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['title', ['title', 'jobTitle', 'job_title']],
  ['personLinkedinUrl', ['personLinkedinUrl', 'person_linkedin_url']],
  ['companyLinkedinUrl', ['companyLinkedinUrl', 'company_linkedin_url']],
  ['personalizedOpeningLine', ['personalizedOpeningLine', 'personalized_opening_line']],
  ['problemParagraph', ['problemParagraph', 'problem_paragraph']],
  ['pitch', ['pitch']],
  ['cta', ['cta']],
];

export function mergeLeadPersonalizationFields(rawLead: any): Record<string, any> {
  const base = (rawLead && typeof rawLead === 'object' && (rawLead.custom_fields || rawLead.customFields)) || {};
  const merged: Record<string, any> = { ...base };
  if (!rawLead || typeof rawLead !== 'object') return merged;

  for (const [targetKey, sourceKeys] of PERSONALIZATION_SOURCE_KEYS) {
    const existing = merged[targetKey];
    if (typeof existing === 'string' && existing.trim()) continue;
    for (const sourceKey of sourceKeys) {
      const value = rawLead[sourceKey];
      if (typeof value === 'string' && value.trim()) {
        merged[targetKey] = value.trim();
        break;
      }
    }
  }

  return merged;
}
