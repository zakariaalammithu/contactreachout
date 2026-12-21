/**
 * Serializes a single campaign's "pick the next lead and send it" step
 * across browser tabs using the Web Locks API, so two tabs running the
 * same campaign-runner interval can never both read sendableLeads[0]
 * for the same campaign and submit it twice. A tab that cannot acquire
 * the lock immediately (another tab is already sending for this
 * campaign) skips this campaign for this tick instead of waiting — the
 * 2s watchdog retries on the next tick, so nothing is lost.
 *
 * Browsers without navigator.locks (older Safari/Firefox) fall back to
 * running fn() unguarded, unchanged from the pre-lock behavior.
 */
export const LOCK_UNAVAILABLE = Symbol('campaign-send-lock-unavailable');

export async function withCampaignSendLock<T>(
  campaignId: string,
  fn: () => Promise<T>
): Promise<T | typeof LOCK_UNAVAILABLE> {
  const locks = typeof navigator !== 'undefined' ? (navigator as any).locks : undefined;
  if (!locks || typeof locks.request !== 'function') {
    return fn();
  }

  let ran = false;
  let result: T | typeof LOCK_UNAVAILABLE = LOCK_UNAVAILABLE;
  await locks.request(`campaign-send:${campaignId}`, { ifAvailable: true }, async (lock: any) => {
    if (!lock) return;
    ran = true;
    result = await fn();
  });
  return ran ? result : LOCK_UNAVAILABLE;
}
