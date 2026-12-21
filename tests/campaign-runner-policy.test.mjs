import { describe, it, expect } from 'vitest';
import { resolveSubmissionDelayMs, resolveDailySubmissionLimit, countDeliveredToday, nextDayMidnightISO, isDelayElapsed, isDuplicatePreventionEnabled, collectCrossCampaignDeliveredDomains, countConsecutiveFailuresAtHead, resolvePauseAfterConsecutiveFailuresThreshold, isStopOnSecurityChallengeEnabled, resolveRateLimitPerMinute, countAttemptsInLastMinute } from '../src/lib/services/campaign-runner-policy.ts';

describe('campaign runner policy (sequential pacing)', () => {
  it('uses the campaign delay, defaulting to 5s', () => {
    expect(resolveSubmissionDelayMs({ submissionDelaySeconds: 10 })).toBe(10_000);
    expect(resolveSubmissionDelayMs({})).toBe(5_000);
    expect(resolveSubmissionDelayMs({ submissionDelaySeconds: 0 })).toBe(0);
  });

  it('uses the campaign daily limit, defaulting to 100', () => {
    expect(resolveDailySubmissionLimit({ dailySubmissionLimit: 25 })).toBe(25);
    expect(resolveDailySubmissionLimit({})).toBe(100);
  });

  it('counts only today’s DELIVERED logs', () => {
    const now = new Date(2026, 9, 29, 14, 0, 0);
    const logs = [
      { status: 'DELIVERED', timestamp: new Date(2026, 9, 29, 10, 0, 0).toISOString() },
      { status: 'DELIVERED', timestamp: new Date(2026, 9, 28, 10, 0, 0).toISOString() },
      { status: 'FAILED', timestamp: new Date(2026, 9, 29, 11, 0, 0).toISOString() },
      { status: 'DELIVERED' },
    ];
    expect(countDeliveredToday(logs, now)).toBe(1);
  });

  it('defers to tomorrow local midnight', () => {
    const now = new Date(2026, 9, 29, 14, 30, 0);
    const retry = new Date(nextDayMidnightISO(now));
    expect(retry.getFullYear()).toBe(2026);
    expect(retry.getMonth()).toBe(9);
    expect(retry.getDate()).toBe(30);
    expect(retry.getHours()).toBe(0);
  });

  it('enforces the delay gate', () => {
    expect(isDelayElapsed(undefined, 5000, 100_000)).toBe(true);
    expect(isDelayElapsed(90_000, 5000, 100_000)).toBe(true);
    expect(isDelayElapsed(98_000, 5000, 100_000)).toBe(false);
    expect(isDelayElapsed(98_000, 0, 100_000)).toBe(true);
  });

  it('defaults preventDuplicateSubmissions to on', () => {
    expect(isDuplicatePreventionEnabled({})).toBe(true);
    expect(isDuplicatePreventionEnabled({ preventDuplicateSubmissions: false })).toBe(false);
    expect(isDuplicatePreventionEnabled({ preventDuplicateSubmissions: true })).toBe(true);
  });

  it('collects DELIVERED domains from other campaigns, excluding the current one', () => {
    const campaigns = [
      { id: 'camp-a', logs: [{ status: 'DELIVERED', domain: 'Acme.com' }, { status: 'FAILED', domain: 'other.com' }] },
      { id: 'camp-b', logs: [{ status: 'DELIVERED', url: 'https://beta.io/contact' }] },
      { id: 'camp-c', logs: [{ status: 'DELIVERED', domain: 'acme.com' }] },
    ];
    const domains = collectCrossCampaignDeliveredDomains(campaigns, 'camp-c');
    expect(domains.has('acme.com')).toBe(true);
    expect(domains.has('beta.io')).toBe(true);
    expect(domains.has('other.com')).toBe(false);
    expect(domains.size).toBe(2);
  });

  it('returns an empty set when there are no other campaigns or logs', () => {
    expect(collectCrossCampaignDeliveredDomains([], 'camp-a').size).toBe(0);
    expect(collectCrossCampaignDeliveredDomains([{ id: 'camp-a', logs: [] }], 'camp-a').size).toBe(0);
    expect(collectCrossCampaignDeliveredDomains([{ id: 'camp-a' }], 'camp-b').size).toBe(0);
  });

  it('counts consecutive failures at the head of the (newest-first) log list', () => {
    const logs = [
      { status: 'FAILED' },
      { status: 'NO-FORM' },
      { status: 'UNREACHABLE' },
      { status: 'DELIVERED' },
      { status: 'FAILED' },
    ];
    expect(countConsecutiveFailuresAtHead(logs)).toBe(3);
  });

  it('stops counting at the first non-failure outcome, including REVIEW/BLOCKED/SKIPPED', () => {
    expect(countConsecutiveFailuresAtHead([{ status: 'REVIEW' }, { status: 'FAILED' }])).toBe(0);
    expect(countConsecutiveFailuresAtHead([{ status: 'BLOCKED_NO_CREDITS' }, { status: 'FAILED' }])).toBe(0);
    expect(countConsecutiveFailuresAtHead([{ status: 'SKIPPED' }, { status: 'FAILED' }])).toBe(0);
    expect(countConsecutiveFailuresAtHead([])).toBe(0);
  });

  it('resolves the configured pause threshold, defaulting to 5, disabled at 0', () => {
    expect(resolvePauseAfterConsecutiveFailuresThreshold({})).toBe(5);
    expect(resolvePauseAfterConsecutiveFailuresThreshold({ pauseAfterConsecutiveFailures: 10 })).toBe(10);
    expect(resolvePauseAfterConsecutiveFailuresThreshold({ pauseAfterConsecutiveFailures: 0 })).toBe(0);
    expect(resolvePauseAfterConsecutiveFailuresThreshold({ pauseAfterConsecutiveFailures: -1 })).toBe(0);
  });

  it('defaults stopOnSecurityChallenge to on', () => {
    expect(isStopOnSecurityChallengeEnabled({})).toBe(true);
    expect(isStopOnSecurityChallengeEnabled({ stopOnSecurityChallenge: false })).toBe(false);
  });

  it('resolves the configured rate limit, defaulting to 10, disabled at 0', () => {
    expect(resolveRateLimitPerMinute({})).toBe(10);
    expect(resolveRateLimitPerMinute({ rateLimitPerMinute: 3 })).toBe(3);
    expect(resolveRateLimitPerMinute({ rateLimitPerMinute: 0 })).toBe(0);
    expect(resolveRateLimitPerMinute({ rateLimitPerMinute: -5 })).toBe(0);
  });

  it('counts real attempts in the last 60s, excluding SCHEDULED and SKIPPED', () => {
    const now = new Date(2026, 9, 29, 14, 0, 0);
    const logs = [
      { status: 'DELIVERED', timestamp: new Date(2026, 9, 29, 13, 59, 50).toISOString() },
      { status: 'FAILED', timestamp: new Date(2026, 9, 29, 13, 59, 30).toISOString() },
      { status: 'SCHEDULED', timestamp: new Date(2026, 9, 29, 13, 59, 55).toISOString() },
      { status: 'SKIPPED', timestamp: new Date(2026, 9, 29, 13, 59, 55).toISOString() },
      { status: 'REVIEW', timestamp: new Date(2026, 9, 29, 13, 58, 0).toISOString() }, // > 60s ago
    ];
    expect(countAttemptsInLastMinute(logs, now)).toBe(2);
  });
});
