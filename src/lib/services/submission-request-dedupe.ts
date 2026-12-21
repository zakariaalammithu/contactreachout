/**
 * Per-server-instance guard against the SAME lead (campaignId+leadId)
 * reaching the real outreach pipeline twice within a short window —
 * e.g. a page refresh firing a second /api/campaigns/process request
 * while the first is still in flight on the server, or a client-side
 * retry arriving just after the first attempt already completed.
 *
 * This closes a race the client-side protections (the cross-tab Web
 * Lock in campaign-tab-lock.ts, and the isBusyRef reentrancy guard in
 * campaigns/page.tsx) cannot: both live only in the browser tab's
 * memory, which a refresh destroys, while a request already in flight
 * on the server keeps running.
 *
 * Like the browser-worker's own in-memory idempotency store (see
 * browser-worker/README.md), this is NOT durable across a server
 * restart or multiple concurrent instances — it is a best-effort,
 * additive safety net on top of the credit ledger's own idempotency
 * key (credit-wallet-server-service.ts) and the worker's own
 * duplicate-submission handling, not a replacement for either.
 */

export interface SubmissionDedupeEntry {
  status: 'in_flight' | 'done';
  at: number;
  responseBody?: unknown;
}

const DEFAULT_TTL_MS = 2 * 60 * 1000;

export class SubmissionRequestDedupe {
  private entries = new Map<string, SubmissionDedupeEntry>();

  constructor(private ttlMs: number = DEFAULT_TTL_MS) {}

  key(campaignId: string | undefined, leadId: string | undefined): string {
    return `${campaignId || 'manual'}:${leadId || 'unknown'}`;
  }

  private prune(now: number): void {
    for (const [entryKey, entry] of this.entries) {
      if (now - entry.at > this.ttlMs) this.entries.delete(entryKey);
    }
  }

  /** The live entry for this key, if still within the TTL window (and prunes stale entries along the way). */
  check(key: string, now: number = Date.now()): SubmissionDedupeEntry | undefined {
    this.prune(now);
    return this.entries.get(key);
  }

  markInFlight(key: string, now: number = Date.now()): void {
    this.entries.set(key, { status: 'in_flight', at: now });
  }

  markDone(key: string, responseBody: unknown, now: number = Date.now()): void {
    this.entries.set(key, { status: 'done', at: now, responseBody });
  }

  /**
   * Releases a key without caching anything — for a branch that never
   * reached the pipeline (schedule window, credit pre-check, killswitch).
   * These are meant to be re-evaluated on every retry (e.g. a SCHEDULED
   * lead is retried every tick), so leaving them cached or stuck
   * in_flight would block or stale-replay a legitimate next attempt.
   */
  release(key: string): void {
    this.entries.delete(key);
  }

  /** Test-only helper. */
  clear(): void {
    this.entries.clear();
  }
}

export const submissionRequestDedupe = new SubmissionRequestDedupe();
