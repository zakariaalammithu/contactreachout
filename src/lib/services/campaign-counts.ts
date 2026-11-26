/**
 * Canonical per-campaign counts, derived from the campaign's prospect
 * snapshot + its outcome logs (extracted from src/app/campaigns/page.tsx
 * 2026-11-26 so the math is unit-testable).
 *
 * A lead's latest non-SCHEDULED log wins (logs are read newest-first into
 * the outcome map). Statuses the counter does not recognise are ignored
 * for every bucket — except that SKIPPED is counted explicitly, so a
 * skipped lead never stays "pending" forever and never inflates failed.
 */

export const normalizeCanonicalDomain = (input: string): string => {
  if (!input || typeof input !== 'string') return '';
  let clean = input.trim().toLowerCase();
  clean = clean.replace(/^https?:\/\//i, '');
  clean = clean.replace(/\/.*$/, '');
  clean = clean.replace(/^www[0-9]*\./i, '');
  clean = clean.replace(/^m\./i, '');
  return clean.trim();
};

export const getCanonicalCampaignCounts = (c: any) => {
  const prospectsList: any[] = Array.isArray(c.prospectsList) ? c.prospectsList : [];
  const logs: any[] = Array.isArray(c.logs) ? c.logs : [];

  const totalProspects = prospectsList.length > 0
    ? prospectsList.length
    : typeof c.totalLeads === 'number'
    ? c.totalLeads
    : typeof c.prospects === 'number'
    ? c.prospects
    : Number(c.totalLeads) || Number(c.prospects) || 0;

  if (logs.length === 0) {
    const skipped = typeof c.skippedCount === 'number' ? c.skippedCount : Number(c.skippedCount) || 0;
    return {
      total: totalProspects,
      sent: typeof c.sentCount === 'number' ? c.sentCount : Number(c.sentCount) || 0,
      dryRunCompleted: typeof c.dryRunCompletedCount === 'number' ? c.dryRunCompletedCount : Number(c.dryRunCompletedCount) || 0,
      failed: typeof c.failedCount === 'number' ? c.failedCount : Number(c.failedCount) || 0,
      noForm: typeof c.noFormCount === 'number' ? c.noFormCount : Number(c.noFormCount) || 0,
      captcha: typeof c.captchaCount === 'number' ? c.captchaCount : Number(c.captchaCount) || 0,
      replied: typeof c.repliedCount === 'number' ? c.repliedCount : Number(c.repliedCount) || 0,
      skipped,
      pending: Math.max(0, totalProspects - (c.sentCount || 0) - (c.failedCount || 0) - (c.noFormCount || 0) - (c.captchaCount || 0) - skipped),
      reachedPercent: totalProspects > 0 ? Math.round(((c.sentCount || 0) / totalProspects) * 100) : 0,
    };
  }

  const outcomeMap = new Map<string, string>();
  const reversedLogs = [...logs].reverse();
  for (const l of reversedLogs) {
    if (!l || typeof l !== 'object') continue;
    const st = String(l.status || l.finalStatus || '').toUpperCase();
    if (st === 'SCHEDULED') continue;

    const leadKey = l.leadId
      ? String(l.leadId).trim()
      : normalizeCanonicalDomain(l.domain || l.url || l.website || '');

    if (!leadKey) continue;
    outcomeMap.set(leadKey, st);
  }

  let sent = 0;
  let dryRunCompleted = 0;
  let failed = 0;
  let noForm = 0;
  let captcha = 0;
  let skipped = 0;

  for (const status of outcomeMap.values()) {
    if (status === 'DELIVERED') sent++;
    else if (status === 'DRY_RUN_COMPLETED') dryRunCompleted++;
    else if (status === 'NO-FORM' || status === 'NO_FORM' || status === 'NO_CONTACT_PAGE') noForm++;
    else if (status === 'REVIEW' || status === 'REVIEW_REQUIRED' || status === 'CAPTCHA_REVIEW' || status === 'CAPTCHA_DETECTED') captcha++;
    else if (status === 'FAILED' || status === 'SUBMIT_FAILED' || status === 'UNREACHABLE' || status === 'EXECUTION_ERROR') failed++;
    else if (status === 'SKIPPED') skipped++;
  }

  const canonicalSent = Math.min(totalProspects > 0 ? totalProspects : sent, sent);
  const pending = Math.max(0, totalProspects - canonicalSent - dryRunCompleted - failed - noForm - captcha - skipped);
  const reachedPercent = totalProspects > 0 ? Math.round((canonicalSent / totalProspects) * 100) : 0;
  const replied = typeof c.repliedCount === 'number' ? c.repliedCount : Number(c.repliedCount) || 0;

  return {
    total: totalProspects,
    sent: canonicalSent,
    dryRunCompleted,
    failed,
    noForm,
    captcha,
    replied,
    skipped,
    pending,
    reachedPercent,
  };
};
