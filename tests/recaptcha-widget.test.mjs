// reCAPTCHA v2 widget rendering (2026-11-26 regression): the api.js loader
// ONLY defines `grecaptcha.ready` — `render`/`reset` arrive later with the
// real implementation (recaptcha__en.js from gstatic). The first version
// called `grecaptcha.render()` as soon as the loader <script> onLoad fired,
// which threw `TypeError: grecaptcha.render is not a function` inside the
// React effect and crashed /contact on every cold load
// ("Application error: a client-side exception has occurred"). The helper
// must go through `grecaptcha.ready()` and never call render/reset on the
// raw global without checking they exist.
import { describe, expect, it, vi } from 'vitest';
import { renderRecaptchaWidget, resetRecaptchaWidget } from '@/lib/services/recaptcha-widget';

const container = {};
const sitekey = 'test-site-key';

function callbacks() {
  return {
    onToken: vi.fn(),
    onExpired: vi.fn(),
    onRendered: vi.fn(),
  };
}

describe('renderRecaptchaWidget', () => {
  it('does NOT call render while only the loader stub exists, then renders once the real API arrives', () => {
    // Exactly what api.js creates: only `ready`, no `render` yet.
    const queued = [];
    const grecaptcha = { ready: (cb) => { queued.push(cb); } };
    const cb = callbacks();

    expect(() =>
      renderRecaptchaWidget(grecaptcha, container, sitekey, cb),
    ).not.toThrow();
    expect(queued).toHaveLength(1);
    expect(cb.onRendered).not.toHaveBeenCalled();

    // The real implementation arrives (recaptcha__en.js loads) and the
    // stub's ready queue flushes — now render exists and is called once.
    grecaptcha.render = vi.fn(() => 7);
    for (const fn of queued) fn();

    expect(grecaptcha.render).toHaveBeenCalledTimes(1);
    const [passedContainer, params] = grecaptcha.render.mock.calls[0];
    expect(passedContainer).toBe(container);
    expect(params.sitekey).toBe(sitekey);
    expect(typeof params.callback).toBe('function');
    expect(typeof params['expired-callback']).toBe('function');
    expect(cb.onRendered).toHaveBeenCalledTimes(1);
    expect(cb.onRendered).toHaveBeenCalledWith(7);

    // The token wiring works: solving the widget delivers the token.
    params.callback('tok-123');
    expect(cb.onToken).toHaveBeenCalledWith('tok-123');
    params['expired-callback']();
    expect(cb.onExpired).toHaveBeenCalledTimes(1);
  });

  it('renders immediately when the full API is already loaded', () => {
    const grecaptcha = {
      ready: (cb) => cb(),
      render: vi.fn(() => 3),
    };
    const cb = callbacks();
    renderRecaptchaWidget(grecaptcha, container, sitekey, cb);
    expect(grecaptcha.render).toHaveBeenCalledTimes(1);
    expect(cb.onRendered).toHaveBeenCalledWith(3);
  });

  it('does nothing (no throw) when the script never loaded', () => {
    const cb = callbacks();
    expect(() => renderRecaptchaWidget(undefined, container, sitekey, cb)).not.toThrow();
    expect(() => renderRecaptchaWidget(null, container, sitekey, cb)).not.toThrow();
    expect(cb.onRendered).not.toHaveBeenCalled();
  });

  it('does nothing (no throw) when ready fires but render never arrives', () => {
    const grecaptcha = { ready: (cb) => cb() };
    const cb = callbacks();
    expect(() => renderRecaptchaWidget(grecaptcha, container, sitekey, cb)).not.toThrow();
    expect(cb.onRendered).not.toHaveBeenCalled();
  });
});

describe('resetRecaptchaWidget', () => {
  it('resets a rendered widget', () => {
    const grecaptcha = { reset: vi.fn() };
    resetRecaptchaWidget(grecaptcha, 7);
    expect(grecaptcha.reset).toHaveBeenCalledWith(7);
  });

  it('does nothing (no throw) when the API never loaded, has no reset, or there is no widget', () => {
    expect(() => resetRecaptchaWidget(undefined, 7)).not.toThrow();
    expect(() => resetRecaptchaWidget({ reset: undefined }, 7)).not.toThrow();
    const grecaptcha = { reset: vi.fn() };
    resetRecaptchaWidget(grecaptcha, null);
    expect(grecaptcha.reset).not.toHaveBeenCalled();
  });
});
