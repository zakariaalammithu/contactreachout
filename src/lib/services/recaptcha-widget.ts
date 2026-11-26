// Client-side Google reCAPTCHA v2 widget rendering.
//
// ROOT CAUSE (2026-11-26, /contact black screen):
// the api.js loader ONLY defines `grecaptcha.ready` — `render`, `reset` and
// `getResponse` arrive later with the real implementation
// (recaptcha__en.js from gstatic, loaded asynchronously by the loader).
// Calling `grecaptcha.render()` as soon as the loader <script> onLoad fires
// therefore throws `TypeError: grecaptcha.render is not a function` inside
// the React effect, and Next.js shows "Application error: a client-side
// exception has occurred" on every cold load. The ONLY safe way is
// `grecaptcha.ready()`: it queues the callback until the real API is ready,
// or runs it immediately once loaded. Never call render/reset directly on
// the raw global — always go through this helper, which also guards the
// case where the API never arrives (script blocked) instead of throwing.
export type GrecaptchaApi = {
  ready?: (callback: () => void) => void;
  render?: (
    container: HTMLElement,
    parameters: {
      sitekey: string;
      callback?: (token: string) => void;
      'expired-callback'?: () => void;
    },
  ) => number;
  reset?: (widgetId?: number) => void;
};

export type RecaptchaWidgetCallbacks = {
  onToken: (token: string) => void;
  onExpired: () => void;
  onRendered: (widgetId: number) => void;
};

export function renderRecaptchaWidget(
  grecaptcha: GrecaptchaApi | undefined | null,
  container: HTMLElement,
  sitekey: string,
  callbacks: RecaptchaWidgetCallbacks,
): void {
  if (!grecaptcha || typeof grecaptcha.ready !== 'function') return;
  grecaptcha.ready(() => {
    // The real API may still not have arrived (or the script is blocked);
    // silently skip instead of throwing.
    if (typeof grecaptcha.render !== 'function') return;
    const widgetId = grecaptcha.render(container, {
      sitekey,
      callback: callbacks.onToken,
      'expired-callback': callbacks.onExpired,
    });
    callbacks.onRendered(widgetId);
  });
}

// Reset a rendered widget. Safe to call even when the API never loaded.
export function resetRecaptchaWidget(
  grecaptcha: GrecaptchaApi | undefined | null,
  widgetId: number | null,
): void {
  if (!grecaptcha || typeof grecaptcha.reset !== 'function' || widgetId === null) return;
  grecaptcha.reset(widgetId);
}
