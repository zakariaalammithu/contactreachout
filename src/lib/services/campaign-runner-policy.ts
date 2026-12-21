/**
 * Pure pacing policy for the campaign runner (the /campaigns loop).
 * Kept free of React so it can be unit-tested: sequential execution,
 * the configured delay between submissions, and the daily limit are
 * decided here, and the loop enforces them.
 */
import { CANONICAL_DEFAULT_SAFETY_CONFIG } from './processing-controls-service';

export function resolveSubmissionDelayMs(campaign: {
  submissionDelaySeconds?: number | null;
}): number {
  const seconds = campaign.submissionDelaySeconds ?? CANONICAL_DEFAULT_SAFETY_CONFIG.submissionDelaySeconds;
  return Math.max(0, Number(seconds) || 0) * 1000;
}

export function resolveDailySubmissionLimit(campaign: {
  dailySubmissionLimit?: number | null;
}): number {
  const limit = campaign.dailySubmissionLimit ?? CANONICAL_DEFAULT_SAFETY_CONFIG.dailySubmissionLimit;
  return Math.max(1, Number(limit) || 1);
}

interface RunnerLogLike {
  status?: string;
  timestamp?: string;
}

/**
 * Count DELIVERED outcomes dated today (local calendar day of the
 * browser running the campaign). Only logs with a parseable timestamp
 * count; undated logs are ignored rather than guessed.
 */
export function countDeliveredToday(logs: RunnerLogLike[], now = new Date()): number {
  const year = now.getFullYear();
  const month = now.getMonth();
  const day = now.getDate();
  return logs.filter((log) => {
    if (String(log.status || '').toUpperCase() !== 'DELIVERED') return false;
    if (!log.timestamp) return false;
    const t = new Date(log.timestamp);
    return !Number.isNaN(t.getTime()) && t.getFullYear() === year && t.getMonth() === month && t.getDate() === day;
  }).length;
}

/** ISO timestamp for tomorrow at local midnight (daily-limit deferral). */
export function nextDayMidnightISO(now = new Date()): string {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0).toISOString();
}

/** True when the configured delay has elapsed since the last attempt. */
export function isDelayElapsed(lastAtMs: number | undefined, delayMs: number, nowMs = Date.now()): boolean {
  if (!lastAtMs || delayMs <= 0) return true;
  return nowMs - lastAtMs >= delayMs;
}

/**
 * True when `preventDuplicateSubmissions` should be enforced for this
 * campaign (on by default, per CANONICAL_DEFAULT_SAFETY_CONFIG).
 */
export function isDuplicatePreventionEnabled(campaign: { preventDuplicateSubmissions?: boolean | null }): boolean {
  return campaign.preventDuplicateSubmissions ?? CANONICAL_DEFAULT_SAFETY_CONFIG.preventDuplicateSubmissions;
}

/**
 * True when `stopOnSecurityChallenge` should be enforced for this
 * campaign (on by default, per CANONICAL_DEFAULT_SAFETY_CONFIG).
 */
export function isStopOnSecurityChallengeEnabled(campaign: { stopOnSecurityChallenge?: boolean | null }): boolean {
  return campaign.stopOnSecurityChallenge ?? CANONICAL_DEFAULT_SAFETY_CONFIG.stopOnSecurityChallenge;
}

/** 0 or a non-finite value disables the per-minute rate limit (never triggers). */
export function resolveRateLimitPerMinute(campaign: { rateLimitPerMinute?: number | null }): number {
  const raw = Number(campaign.rateLimitPerMinute ?? CANONICAL_DEFAULT_SAFETY_CONFIG.rateLimitPerMinute);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
}

/**
 * Counts actual outreach attempts (any outcome — DELIVERED, FAILED,
 * REVIEW, etc.) logged within the last 60 seconds. SCHEDULED (deferred,
 * never attempted) and SKIPPED (never sent) logs are excluded — rate
 * limiting counts real requests to the pipeline, not entries that
 * represent no network activity at all.
 */
export function countAttemptsInLastMinute(logs: RunnerLogLike[], now = new Date()): number {
  const nowMs = now.getTime();
  const cutoffMs = nowMs - 60_000;
  let count = 0;
  for (const log of Array.isArray(logs) ? logs : []) {
    const status = String(log?.status || '').toUpperCase();
    if (status === 'SCHEDULED' || status === 'SKIPPED') continue;
    const ts = log?.timestamp ? new Date(log.timestamp).getTime() : NaN;
    if (!Number.isNaN(ts) && ts >= cutoffMs && ts <= nowMs) count += 1;
  }
  return count;
}

interface RunnerDeliveredLogLike {
  status?: string;
  domain?: string;
  url?: string;
  website?: string;
}

interface RunnerCampaignLike {
  id?: string;
  logs?: RunnerDeliveredLogLike[];
}

/**
 * Terminal outcomes that count as a genuine send failure for
 * pauseAfterConsecutiveFailures. Deliberately excludes REVIEW/CAPTCHA
 * (queued for a human, not a failure), BLOCKED* (credits/subscription,
 * already paused through a different path) and SKIPPED (never sent).
 */
const FAILURE_LOG_STATUSES = new Set([
  'FAILED',
  'SUBMIT_FAILED',
  'NO-FORM',
  'NO_FORM',
  'NO_CONTACT_PAGE',
  'EXECUTION_ERROR',
  'UNREACHABLE',
  'WORKER_UNAVAILABLE',
]);

/**
 * Counts consecutive failure-type outcomes at the head of a campaign's
 * log list (logs are stored newest-first), stopping at the first
 * non-failure outcome. Used to enforce pauseAfterConsecutiveFailures,
 * which previously had no effect: nothing in the runner ever read it.
 */
export function countConsecutiveFailuresAtHead(logs: Array<{ status?: string }>): number {
  let count = 0;
  for (const log of Array.isArray(logs) ? logs : []) {
    const status = String(log?.status || '').toUpperCase();
    if (!FAILURE_LOG_STATUSES.has(status)) break;
    count += 1;
  }
  return count;
}

/** 0 or a non-finite value disables the auto-pause (never triggers). */
export function resolvePauseAfterConsecutiveFailuresThreshold(campaign: { pauseAfterConsecutiveFailures?: number | null }): number {
  const raw = Number(campaign.pauseAfterConsecutiveFailures ?? CANONICAL_DEFAULT_SAFETY_CONFIG.pauseAfterConsecutiveFailures);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
}

/**
 * Domains that already have a DELIVERED log in any OTHER campaign on
 * this account. `preventDuplicateSubmissions` is meant to stop the
 * account from contacting the same company twice, but the runner's
 * existing per-lead dedupe only ever looked at the current campaign's
 * own logs — a second campaign with an overlapping lead list could
 * still re-send to a domain this account already delivered to.
 */
export function collectCrossCampaignDeliveredDomains(
  allCampaigns: RunnerCampaignLike[],
  currentCampaignId: string
): Set<string> {
  const domains = new Set<string>();
  for (const campaign of allCampaigns) {
    if (!campaign || campaign.id === currentCampaignId) continue;
    const logs = Array.isArray(campaign.logs) ? campaign.logs : [];
    for (const log of logs) {
      if (String(log?.status || '').toUpperCase() !== 'DELIVERED') continue;
      const raw = String(log?.domain || log?.url || log?.website || '');
      const domain = raw.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase().trim();
      if (domain && domain !== 'n/a') domains.add(domain);
    }
  }
  return domains;
}
