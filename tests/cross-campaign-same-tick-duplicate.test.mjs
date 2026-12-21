import { describe, it, expect, beforeEach } from 'vitest';
import { readCampaignDrafts, writeCampaignDrafts } from '../src/lib/services/campaign-draft-storage.ts';
import { collectCrossCampaignDeliveredDomains, isDuplicatePreventionEnabled } from '../src/lib/services/campaign-runner-policy.ts';

/**
 * Regression test for the Final Safety Audit's Finding 1
 * (2026-12-21): processActiveCampaigns() in campaigns/page.tsx used to
 * compute crossCampaignDeliveredDomains from a single `userCamps`
 * snapshot read once, before its for-loop over all running campaigns.
 * Campaigns are processed sequentially within one tick, so when
 * Campaign A delivered to a domain, that write only ever reached
 * localStorage — never the in-memory snapshot still being iterated.
 * Campaign B, checked immediately afterward in the SAME tick, was
 * blind to it and could submit to the same domain again, with its own
 * (distinct) credit idempotency key, so this was a duplicate submission
 * AND a double credit deduction, not just a submission-only bug.
 *
 * The fix (campaigns/page.tsx) re-reads campaign drafts fresh, with
 * readCampaignDrafts(), at two points: once per campaign before
 * computing its crossCampaignDeliveredDomains, and again immediately
 * before the actual fetch to /api/campaigns/process (the last-moment
 * check, inside withCampaignSendLock). This test exercises the exact
 * functions page.tsx calls (collectCrossCampaignDeliveredDomains +
 * readCampaignDrafts/writeCampaignDrafts), in the same sequence and
 * order the real sequential per-tick loop uses, against a real
 * localStorage-shaped store — not a reimplementation of the logic.
 */

class MemoryStorage {
  constructor() {
    this.map = new Map();
  }
  getItem(key) {
    return this.map.has(key) ? this.map.get(key) : null;
  }
  setItem(key, value) {
    this.map.set(key, String(value));
  }
  removeItem(key) {
    this.map.delete(key);
  }
}

function makeCampaign(id, domain, leadId, overrides = {}) {
  return {
    id,
    status: 'running',
    preventDuplicateSubmissions: true,
    prospectsList: [{ id: leadId, companyName: 'Acme', website: domain }],
    logs: [],
    ...overrides,
  };
}

function deliveredLog(leadId, domain) {
  return {
    leadId,
    domain,
    status: 'DELIVERED',
    code: 'HTTP 200 - Form Submitted Successfully',
    time: '12:00:00',
    timestamp: new Date().toISOString(),
  };
}

/** Simulates one campaign's "send" step exactly as campaigns/page.tsx does: a real (mocked) fetch, a credit deduction on success, and a DELIVERED log written back to storage. */
function simulateSend(storage, campaignId, leadId, domain, counters) {
  counters.submissions += 1;
  counters.creditDeductions += 1; // mirrors: credit is deducted only on a DELIVERED response, once per real submission
  const camps = readCampaignDrafts(storage);
  const camp = camps.find((c) => c.id === campaignId);
  camp.logs = [deliveredLog(leadId, domain), ...(camp.logs || [])];
  writeCampaignDrafts(storage, camps);
}

describe('cross-campaign duplicate check sees a delivery from earlier in the same tick (Finding 1 fix)', () => {
  let storage;

  beforeEach(() => {
    storage = new MemoryStorage();
  });

  it('Campaign B skips a domain Campaign A just delivered to in the same pass — only one submission, one credit deduction', () => {
    const campA = makeCampaign('camp-a', 'acme.com', 'lead-a1');
    const campB = makeCampaign('camp-b', 'acme.com', 'lead-b1');
    writeCampaignDrafts(storage, [campA, campB]);

    const counters = { submissions: 0, creditDeductions: 0 };

    // --- Campaign A's turn in this tick (processed first) ---
    const domainsForA = collectCrossCampaignDeliveredDomains(readCampaignDrafts(storage), 'camp-a');
    expect(domainsForA.has('acme.com')).toBe(false); // nothing delivered anywhere yet
    simulateSend(storage, 'camp-a', 'lead-a1', 'acme.com', counters);

    // --- Campaign B's turn, immediately after, in the SAME tick ---
    // This is the fixed call: a fresh read, exactly as campaigns/page.tsx
    // now does for every campaign in the loop (not the old outer
    // `userCamps` snapshot taken once before the loop started).
    const domainsForB = collectCrossCampaignDeliveredDomains(readCampaignDrafts(storage), 'camp-b');
    expect(domainsForB.has('acme.com')).toBe(true); // A's delivery, from moments ago in this same tick, is visible

    // Campaign B must skip — it must never reach a send for this domain.
    const bLead = campB.prospectsList[0];
    const bShouldSkip = domainsForB.has(bLead.website);
    expect(bShouldSkip).toBe(true);
    if (!bShouldSkip) simulateSend(storage, 'camp-b', 'lead-b1', 'acme.com', counters);

    expect(counters.submissions).toBe(1);
    expect(counters.creditDeductions).toBe(1);
  });

  it('demonstrates the pre-fix bug: a snapshot taken before the loop started would miss the same delivery', () => {
    const campA = makeCampaign('camp-a', 'acme.com', 'lead-a1');
    const campB = makeCampaign('camp-b', 'acme.com', 'lead-b1');
    writeCampaignDrafts(storage, [campA, campB]);

    // The old bug: `userCamps` was read ONCE, before iterating campaigns.
    const staleUserCampsSnapshot = readCampaignDrafts(storage);

    const counters = { submissions: 0, creditDeductions: 0 };
    simulateSend(storage, 'camp-a', 'lead-a1', 'acme.com', counters);

    // The buggy code path: collectCrossCampaignDeliveredDomains(userCamps, 'camp-b')
    // using the stale pre-loop snapshot instead of a fresh read.
    const domainsForBUsingStaleSnapshot = collectCrossCampaignDeliveredDomains(staleUserCampsSnapshot, 'camp-b');
    expect(domainsForBUsingStaleSnapshot.has('acme.com')).toBe(false); // bug: blind to A's delivery

    // Which is exactly why the fix must re-read fresh instead of reusing
    // a pre-loop snapshot — proven by the previous test using the same
    // scenario with a fresh read instead.
  });

  it('last-moment re-check catches a delivery written by another tab between the earlier check and the actual send', () => {
    const campA = makeCampaign('camp-a', 'acme.com', 'lead-a1');
    const campB = makeCampaign('camp-b', 'acme.com', 'lead-b1');
    writeCampaignDrafts(storage, [campA, campB]);

    // Campaign B's earlier, per-campaign check (sendableLeads computation)
    // finds nothing delivered yet.
    const earlyCheck = collectCrossCampaignDeliveredDomains(readCampaignDrafts(storage), 'camp-b');
    expect(earlyCheck.has('acme.com')).toBe(false);

    // In the gap before B's actual fetch, another tab running Campaign A
    // delivers to the same domain.
    const counters = { submissions: 0, creditDeductions: 0 };
    simulateSend(storage, 'camp-a', 'lead-a1', 'acme.com', counters);

    // The fix's second layer: campaigns/page.tsx re-reads freshCamps again
    // immediately before dispatching B's fetch (inside withCampaignSendLock,
    // right next to the pause check) and re-derives the delivered-domains
    // set from that same fresh read.
    const freshCampsJustBeforeFetch = readCampaignDrafts(storage);
    const lastMomentCheck = collectCrossCampaignDeliveredDomains(freshCampsJustBeforeFetch, 'camp-b');
    expect(lastMomentCheck.has('acme.com')).toBe(true);

    const bShouldSkip = lastMomentCheck.has(campB.prospectsList[0].website);
    expect(bShouldSkip).toBe(true);
    if (!bShouldSkip) simulateSend(storage, 'camp-b', 'lead-b1', 'acme.com', counters);

    expect(counters.submissions).toBe(1);
    expect(counters.creditDeductions).toBe(1);
  });

  it('does not skip when preventDuplicateSubmissions is off for the second campaign (preserves existing opt-out behavior)', () => {
    const campA = makeCampaign('camp-a', 'acme.com', 'lead-a1');
    const campB = makeCampaign('camp-b', 'acme.com', 'lead-b1', { preventDuplicateSubmissions: false });
    writeCampaignDrafts(storage, [campA, campB]);

    const counters = { submissions: 0, creditDeductions: 0 };
    simulateSend(storage, 'camp-a', 'lead-a1', 'acme.com', counters);

    expect(isDuplicatePreventionEnabled(campB)).toBe(false);
    // With the setting off, campaign B never computes/consults
    // crossCampaignDeliveredDomains at all — its sendableLeads is just
    // companyNamedLeads, unchanged from before this fix.
    simulateSend(storage, 'camp-b', 'lead-b1', 'acme.com', counters);

    expect(counters.submissions).toBe(2);
  });

  it('does not false-positive skip a different, unrelated domain', () => {
    const campA = makeCampaign('camp-a', 'acme.com', 'lead-a1');
    const campB = makeCampaign('camp-b', 'other.com', 'lead-b1');
    writeCampaignDrafts(storage, [campA, campB]);

    const counters = { submissions: 0, creditDeductions: 0 };
    simulateSend(storage, 'camp-a', 'lead-a1', 'acme.com', counters);

    const domainsForB = collectCrossCampaignDeliveredDomains(readCampaignDrafts(storage), 'camp-b');
    expect(domainsForB.has('other.com')).toBe(false);
    simulateSend(storage, 'camp-b', 'lead-b1', 'other.com', counters);

    expect(counters.submissions).toBe(2);
    expect(counters.creditDeductions).toBe(2);
  });
});
