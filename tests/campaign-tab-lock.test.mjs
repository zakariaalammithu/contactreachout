import { describe, expect, it, vi, afterEach } from 'vitest';
import { withCampaignSendLock, LOCK_UNAVAILABLE } from '../src/lib/services/campaign-tab-lock';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('withCampaignSendLock', () => {
  it('runs fn directly when navigator.locks is unavailable (older browsers)', async () => {
    vi.stubGlobal('navigator', {});
    const fn = vi.fn().mockResolvedValue('ok');
    const result = await withCampaignSendLock('camp-1', fn);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(result).toBe('ok');
  });

  it('runs fn and returns its result when the lock is granted', async () => {
    const request = vi.fn(async (name, _opts, callback) => {
      return callback({ name });
    });
    vi.stubGlobal('navigator', { locks: { request } });
    const fn = vi.fn().mockResolvedValue('sent');
    const result = await withCampaignSendLock('camp-1', fn);
    expect(request).toHaveBeenCalledWith('campaign-send:camp-1', { ifAvailable: true }, expect.any(Function));
    expect(fn).toHaveBeenCalledTimes(1);
    expect(result).toBe('sent');
  });

  it('skips fn and returns LOCK_UNAVAILABLE when another tab holds the lock', async () => {
    const request = vi.fn(async (_name, _opts, callback) => callback(null));
    vi.stubGlobal('navigator', { locks: { request } });
    const fn = vi.fn().mockResolvedValue('should not run');
    const result = await withCampaignSendLock('camp-1', fn);
    expect(fn).not.toHaveBeenCalled();
    expect(result).toBe(LOCK_UNAVAILABLE);
  });
});
