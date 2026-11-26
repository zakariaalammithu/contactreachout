// Company-less leads must not block a campaign start (2026-11-26: New
// Campaign 21 with 27 prospects kept bouncing back to Prospects because
// a few leads had no Company Name). The start now proceeds with the
// launchable leads and the runner skips the rest with an honest SKIPPED
// log — never a 400 FAILED, never a send. These tests pin the three
// pure pieces: the shared company resolver, the SKIPPED report
// classification, and the counts math (a skipped lead leaves pending
// instead of staying pending forever or inflating failed).
import { describe, expect, it } from 'vitest';
import { hasCompanyName, resolveLeadCompanyName } from '@/lib/services/lead-company';
import { getCanonicalCampaignCounts } from '@/lib/services/campaign-counts';

describe('resolveLeadCompanyName', () => {
  it('resolves direct camelCase, snake_case and Company fields', () => {
    expect(resolveLeadCompanyName({ companyName: '  Reneka International  ' })).toBe('Reneka International');
    expect(resolveLeadCompanyName({ company_name: 'LA Brands Ltd' })).toBe('LA Brands Ltd');
    expect(resolveLeadCompanyName({ company: 'VirtualRetail' })).toBe('VirtualRetail');
    expect(resolveLeadCompanyName({ 'Company Name': 'Shalimar Trading' })).toBe('Shalimar Trading');
  });

  it('recovers a company carried only in customFields under its original header', () => {
    expect(resolveLeadCompanyName({ customFields: { Business: 'ATA Engineering' } })).toBe('ATA Engineering');
    expect(resolveLeadCompanyName({ custom_fields: { Organisation: 'Brimbank Foods' } })).toBe('Brimbank Foods');
    expect(resolveLeadCompanyName({ customFields: { Brand: 'MKNorth America' } })).toBe('MKNorth America');
  });

  it('returns empty when there is no company anywhere, and rejects domain-like values', () => {
    expect(resolveLeadCompanyName({ website: 'https://reneka.com' })).toBe('');
    expect(resolveLeadCompanyName({ companyName: '   ' })).toBe('');
    expect(resolveLeadCompanyName(null)).toBe('');
    expect(resolveLeadCompanyName({ customFields: { Business: 'example.com' } })).toBe('');
    expect(resolveLeadCompanyName({ customFields: { Business: 'https://example.com' } })).toBe('');
  });

  it('hasCompanyName agrees with the resolver', () => {
    expect(hasCompanyName({ companyName: 'Reneka International' })).toBe(true);
    expect(hasCompanyName({ website: 'https://reneka.com' })).toBe(false);
  });
});

describe('getCanonicalCampaignCounts with SKIPPED leads', () => {
  const lead = (id, website) => ({ id, website, companyName: id.startsWith('skip') ? '' : `Company ${id}` });
  const log = (leadId, status) => ({ leadId, status, domain: `https://site-${leadId}.com` });

  it('counts skipped leads separately: pending reaches 0, failed stays 0', () => {
    const prospectsList = Array.from({ length: 27 }, (_, i) => lead(`lead-${i}`, `https://site-${i}.com`));
    const logs = [
      ...Array.from({ length: 24 }, (_, i) => log(`lead-${i}`, 'DELIVERED')),
      ...['lead-24', 'lead-25', 'lead-26'].map((id) => log(id, 'SKIPPED')),
    ];
    const counts = getCanonicalCampaignCounts({ prospectsList, logs });
    expect(counts.total).toBe(27);
    expect(counts.sent).toBe(24);
    expect(counts.skipped).toBe(3);
    expect(counts.failed).toBe(0);
    expect(counts.pending).toBe(0);
  });

  it('an all-skipped campaign is done, not pending forever', () => {
    const prospectsList = [lead('skip-1', 'https://a.com'), lead('skip-2', 'https://b.com')];
    const logs = [log('skip-1', 'SKIPPED'), log('skip-2', 'SKIPPED')];
    const counts = getCanonicalCampaignCounts({ prospectsList, logs });
    expect(counts.skipped).toBe(2);
    expect(counts.pending).toBe(0);
    expect(counts.failed).toBe(0);
  });

  it('a SKIPPED log does not count as failed, no-form or captcha', () => {
    const prospectsList = [lead('lead-1', 'https://a.com'), lead('skip-1', 'https://b.com')];
    const logs = [log('lead-1', 'FAILED'), log('skip-1', 'SKIPPED')];
    const counts = getCanonicalCampaignCounts({ prospectsList, logs });
    expect(counts.failed).toBe(1);
    expect(counts.skipped).toBe(1);
    expect(counts.noForm).toBe(0);
    expect(counts.captcha).toBe(0);
    expect(counts.pending).toBe(0);
  });

  it('preserves a stored skippedCount when there are no logs yet', () => {
    const counts = getCanonicalCampaignCounts({ prospectsList: Array.from({ length: 5 }, (_, i) => lead(`lead-${i}`, `https://s${i}.com`)), logs: [], skippedCount: 2, sentCount: 1 });
    expect(counts.skipped).toBe(2);
    expect(counts.pending).toBe(2);
  });
});
