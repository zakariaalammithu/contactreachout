import { describe, expect, it } from 'vitest';
import { SubmissionRequestDedupe } from '../src/lib/services/submission-request-dedupe';

describe('SubmissionRequestDedupe', () => {
  it('builds a stable key from campaignId + leadId, with safe fallbacks', () => {
    const dedupe = new SubmissionRequestDedupe();
    expect(dedupe.key('camp-1', 'lead-1')).toBe('camp-1:lead-1');
    expect(dedupe.key(undefined, 'lead-1')).toBe('manual:lead-1');
    expect(dedupe.key('camp-1', undefined)).toBe('camp-1:unknown');
  });

  it('reports no entry for a key that has never been seen', () => {
    const dedupe = new SubmissionRequestDedupe();
    expect(dedupe.check('camp-1:lead-1')).toBeUndefined();
  });

  it('marks a key in_flight, then done, and returns the cached response body', () => {
    const dedupe = new SubmissionRequestDedupe();
    const key = dedupe.key('camp-1', 'lead-1');
    dedupe.markInFlight(key, 1000);
    expect(dedupe.check(key, 1000)).toEqual({ status: 'in_flight', at: 1000 });

    dedupe.markDone(key, { success: true, telemetry: { status: 'DELIVERED' } }, 1500);
    const done = dedupe.check(key, 1500);
    expect(done?.status).toBe('done');
    expect(done?.responseBody).toEqual({ success: true, telemetry: { status: 'DELIVERED' } });
  });

  it('expires an entry once the TTL has elapsed, allowing a fresh attempt', () => {
    const dedupe = new SubmissionRequestDedupe(1000);
    const key = dedupe.key('camp-1', 'lead-1');
    dedupe.markInFlight(key, 0);
    expect(dedupe.check(key, 500)).toBeDefined();
    expect(dedupe.check(key, 1500)).toBeUndefined();
  });

  it('releases an entry so the next check sees it as fresh', () => {
    const dedupe = new SubmissionRequestDedupe();
    const key = dedupe.key('camp-1', 'lead-1');
    dedupe.markInFlight(key, 0);
    expect(dedupe.check(key, 0)).toBeDefined();
    dedupe.release(key);
    expect(dedupe.check(key, 0)).toBeUndefined();
  });

  it('keeps separate entries per campaign+lead key', () => {
    const dedupe = new SubmissionRequestDedupe();
    dedupe.markInFlight(dedupe.key('camp-1', 'lead-1'), 0);
    expect(dedupe.check(dedupe.key('camp-1', 'lead-2'), 0)).toBeUndefined();
    expect(dedupe.check(dedupe.key('camp-2', 'lead-1'), 0)).toBeUndefined();
  });
});
