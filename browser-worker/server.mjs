import http from 'node:http';
import { chromium } from 'playwright';
import { parseAllowedDomains, isHealthy, isTargetAllowed } from './allowlist.mjs';
import { successPattern, visibleSuccessPattern, jsonIndicatesSuccess } from './success-patterns.mjs';

const port = Number(process.env.PORT || 8080);
const secret = process.env.BROWSER_WORKER_AUTH_SECRET;
const allowedDomains = parseAllowedDomains(process.env.BROWSER_WORKER_ALLOWED_DOMAINS);
const appUrl = (process.env.CONTACTREACHOUT_APP_URL || '').trim();
const idempotency = new Map();
// Success phrases + JSON acceptance live in success-patterns.mjs (shared
// with the unit tests). The visible-text pattern mirrors the app's
// SUCCESS_SIGNATURES, minus bare "thanks".
const blockedPattern = /captcha|recaptcha|turnstile|hcaptcha|security check|verify you are human|access denied/i;

function send(res, status, payload) { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(payload)); }
function safeSelector(selector) { return typeof selector === 'string' && selector.length > 0 && selector.length <= 500; }

http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/healthz') {
    const healthy = isHealthy({ secret, staticDomains: allowedDomains, appUrl });
    return send(res, healthy ? 200 : 503, { status: healthy ? 'ok' : 'misconfigured' });
  }
  if (req.method === 'POST' && req.url === '/detect') {
    if (!secret || req.headers.authorization !== `Bearer ${secret}`) return send(res, 401, { error: 'Unauthorized' });
    let raw = ''; for await (const chunk of req) { raw += chunk; if (raw.length > 250_000) return send(res, 413, { error: 'Payload too large' }); }
    let job; try { job = JSON.parse(raw); } catch { return send(res, 400, { error: 'Invalid JSON' }); }
    const targetAllowed = await isTargetAllowed({ staticDomains: allowedDomains, appUrl, secret, url: job.url });
    if (!targetAllowed || typeof job.url !== 'string') return send(res, 400, { error: 'Invalid or disallowed target' });
    const timeoutMs = Math.min(Math.max(Number(job.timeoutMs) || 15_000, 1_000), 25_000);
    let browser;
    try {
      browser = await chromium.launch({ headless: true });
      const page = await browser.newPage();
      const gotoResponse = await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      // A missing path (404) usually cannot host a form, but some site
      // builders/SPAs return a 4xx status on every path while still
      // rendering a real page (and a real form) client-side. Give a 4xx
      // response a short hydration window instead of trusting the status
      // code alone: a genuinely dead path still returns fast, while a
      // client-rendered one gets a real chance to show its form.
      const badStatus = Boolean(gotoResponse && gotoResponse.status() >= 400);
      // Let client-rendered (JS) forms hydrate before extracting: static
      // HTML alone cannot see them, which is exactly why this endpoint
      // exists (the app's fetch-based detection cannot).
      await page.waitForSelector('form', { timeout: badStatus ? 1_500 : 3_000 }).catch(() => {});
      if (!badStatus) await page.waitForTimeout(1200);
      // 504 fix: CAPTCHA check on VISIBLE text only (title + rendered
      // body text), not full HTML. Script tags on ordinary WordPress /
      // WPForms pages mention recaptcha/turnstile without any visible
      // challenge, and matching those strings marked every candidate
      // CAPTCHA, burning the whole loop until the platform timed out.
      // A real visible challenge still matches. The submit handler
      // keeps its full-content check, so a protected form still fails
      // closed at submit time.
      const visibleText = await page.evaluate(() => {
        const title = document.title || '';
        const bodyText = document.body ? document.body.innerText || '' : '';
        return `${title}\n${bodyText}`;
      }).catch(() => '');
      if (blockedPattern.test(visibleText)) return send(res, 200, { status: 'CAPTCHA_DETECTED', hasForm: false, forms: [], finalUrl: page.url() });
      const extractForms = () => page.evaluate(() => {
        const cssPath = (el) => {
          const parts = [];
          let node = el;
          while (node && node.nodeType === 1 && parts.length < 6) {
            let part = node.tagName.toLowerCase();
            if (node.id) { parts.unshift(`#${CSS.escape(node.id)}`); break; }
            const parent = node.parentElement;
            if (parent) {
              const siblings = Array.from(parent.children).filter((s) => s.tagName === node.tagName);
              if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(node) + 1})`;
            }
            parts.unshift(part);
            node = parent;
          }
          return parts.join(' > ');
        };
        const labelText = (el) => {
          if (el.id) {
            const lab = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
            if (lab) return (lab.textContent || '').trim();
          }
          const wrap = el.closest('label');
          if (wrap) return (wrap.textContent || '').trim();
          return el.getAttribute('aria-label') || el.getAttribute('placeholder') || '';
        };
        return Array.from(document.querySelectorAll('form')).map((form, formIndex) => {
          const fields = [];
          Array.from(form.elements || []).forEach((el) => {
            const tag = (el.tagName || '').toLowerCase();
            if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') return;
            const type = (el.getAttribute('type') || (tag === 'textarea' ? 'textarea' : tag === 'select' ? 'select-one' : 'text')).toLowerCase();
            if (type === 'submit' || type === 'button' || type === 'hidden') return;
            const name = el.getAttribute('name') || '';
            const id = el.getAttribute('id') || '';
            let selector;
            if (id) selector = `#${CSS.escape(id)}`;
            else if (name) selector = `[name="${name.replace(/"/g, '\\"')}"]`;
            else selector = cssPath(el);
            const field = { selector, name, tag, type, required: Boolean(el.required || el.getAttribute('aria-required') === 'true'), label: labelText(el) };
            if (tag === 'select') {
              field.options = Array.from(el.options || []).map((o) => ({ label: (o.textContent || '').trim(), value: o.value }));
            }
            fields.push(field);
          });
          const rawAction = form.getAttribute('action') || '';
          let action = rawAction;
          try { action = rawAction ? new URL(rawAction, window.location.href).href : ''; } catch { action = rawAction; }
          return {
            selector: form.id ? `#${CSS.escape(form.id)}` : (document.querySelectorAll('form').length === 1 ? 'form' : `:nth-match(form, ${formIndex + 1})`),
            action,
            method: (form.getAttribute('method') || 'post').toLowerCase(),
            fields,
          };
        });
      });
      let forms = await extractForms();
      // Public alternative contact options on the rendered page.
      // Report-only: the app never auto-sends to them.
      const contactLinks = await page.evaluate(() => {
        const emails = [];
        const phones = [];
        const whatsapp = [];
        const seen = new Set();
        document.querySelectorAll('a[href]').forEach((a) => {
          const href = (a.getAttribute('href') || '').trim();
          const lower = href.toLowerCase();
          if (lower.startsWith('mailto:')) {
            const v = href.slice(7).split('?')[0].trim();
            if (v && !seen.has(`e:${v}`) && emails.length < 3) { seen.add(`e:${v}`); emails.push(v); }
          } else if (lower.startsWith('tel:')) {
            const v = href.slice(4).trim();
            if (v && !seen.has(`t:${v}`) && phones.length < 3) { seen.add(`t:${v}`); phones.push(v); }
          } else if (/whatsapp\.com|wa\.me/i.test(href)) {
            if (!seen.has(`w:${href}`) && whatsapp.length < 3) { seen.add(`w:${href}`); whatsapp.push(href); }
          }
        });
        return { emails, phones, whatsapp };
      }).catch(() => ({ emails: [], phones: [], whatsapp: [] }));
      let withFields = forms.filter((f) => f.fields.length > 0);
      let popupRevealed = false;
      if (withFields.length === 0) {
        // No visible form: some sites reveal the form only after a
        // contact trigger is clicked (popup/modal/slide-in). Try up to
        // 3 toggle-style triggers only (buttons, role=button, or
        // fragment links) — never a submit/send/subscribe/login
        // control, and never a real navigation link (that page is a
        // separate candidate). Stop at once on navigation.
        const isTriggerSrc = `
          const isTrigger = (el) => {
            const t = ((el.textContent || '').trim() + ' ' + (el.getAttribute('aria-label') || '')).toLowerCase();
            if (!t) return false;
            if (/submit|send|subscribe|newsletter|login|sign\\s*in|search/.test(t)) return false;
            return /contact|get in touch|request.*callback|book.*appointment|book.*call|talk to sales|inquir|request.*quote/.test(t);
          };
        `;
        const triggerCount = await page.evaluate(new Function(`
          ${isTriggerSrc}
          return Array.from(document.querySelectorAll('button, a, [role="button"]')).filter((el) => {
            if (!isTrigger(el)) return false;
            if (el.tagName === 'A') {
              const href = (el.getAttribute('href') || '').trim();
              if (href && !href.startsWith('#') && !href.toLowerCase().startsWith('javascript:')) return false;
            }
            return true;
          }).length;
        `)).catch(() => 0);
        const attempts = Math.min(triggerCount, 3);
        for (let i = 0; i < attempts; i++) {
          const beforeUrl = page.url().split('#')[0];
          const clicked = await page.evaluate(new Function('idx', `
            ${isTriggerSrc}
            const triggers = Array.from(document.querySelectorAll('button, a, [role="button"]')).filter((el) => {
              if (!isTrigger(el)) return false;
              if (el.tagName === 'A') {
                const href = (el.getAttribute('href') || '').trim();
                if (href && !href.startsWith('#') && !href.toLowerCase().startsWith('javascript:')) return false;
              }
              return true;
            });
            if (idx >= triggers.length) return false;
            triggers[idx].click();
            return true;
          `), i).catch(() => false);
          if (!clicked) continue;
          await page.waitForTimeout(800).catch(() => {});
          if (page.url().split('#')[0] !== beforeUrl) break;
          const revealed = await extractForms().catch(() => []);
          const revealedWithFields = revealed.filter((f) => f.fields.length > 0);
          if (revealedWithFields.length > 0) { withFields = revealedWithFields; popupRevealed = true; break; }
        }
      }
      if (withFields.length === 0 && !popupRevealed) {
        // Last resort: some site builders/SPAs only expose the contact
        // form through a real in-page navigation from this page (e.g. a
        // "Contact" nav link), and return a bare/broken response when
        // that exact contact URL is requested directly — there is no
        // app to hydrate there at all, only client-side routing reaches
        // it. Follow one same-origin contact-looking link, as a real
        // visitor would, then look again. Harmless even when the
        // orchestrator also tries that URL as its own candidate.
        const clickedContactLink = await page.evaluate(() => {
          const pattern = /contact|get in touch|reach us|enquir|inquir/i;
          const links = Array.from(document.querySelectorAll('a[href]'));
          for (const a of links) {
            const href = (a.getAttribute('href') || '').trim();
            const lower = href.toLowerCase();
            if (!href || lower.startsWith('#') || lower.startsWith('javascript:') || lower.startsWith('mailto:') || lower.startsWith('tel:')) continue;
            let url;
            try { url = new URL(href, window.location.href); } catch { continue; }
            if (url.origin !== window.location.origin) continue;
            const text = (a.textContent || '').trim();
            if (pattern.test(text) || pattern.test(url.pathname)) { a.click(); return true; }
          }
          return false;
        }).catch(() => false);
        if (clickedContactLink) {
          await page.waitForTimeout(1000).catch(() => {});
          await page.waitForSelector('form', { timeout: 2_000 }).catch(() => {});
          const revealed = await extractForms().catch(() => []);
          const revealedWithFields = revealed.filter((f) => f.fields.length > 0);
          if (revealedWithFields.length > 0) withFields = revealedWithFields;
        }
      }
      return send(res, 200, { status: withFields.length > 0 ? 'DETECTED' : 'NOT_FOUND', hasForm: withFields.length > 0, forms: withFields, contactLinks, popupRevealed, finalUrl: page.url() });
    } catch (error) {
      return send(res, 200, { status: 'NAVIGATION_FAILED', hasForm: false, forms: [], errorMessage: error instanceof Error ? error.message : 'Worker failure' });
    } finally { await browser?.close().catch(() => {}); }
  }
  if (req.method !== 'POST' || req.url !== '/submit') return send(res, 404, { error: 'Not found' });
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) return send(res, 401, { error: 'Unauthorized' });
  let raw = ''; for await (const chunk of req) { raw += chunk; if (raw.length > 250_000) return send(res, 413, { error: 'Payload too large' }); }
  let job; try { job = JSON.parse(raw); } catch { return send(res, 400, { error: 'Invalid JSON' }); }
  const targetAllowed = await isTargetAllowed({ staticDomains: allowedDomains, appUrl, secret, url: job.contactPageUrl });
  if (!targetAllowed || !Array.isArray(job.fields) || !job.idempotencyKey) return send(res, 400, { error: 'Invalid or disallowed target' });
  if (idempotency.has(job.idempotencyKey)) return send(res, 409, { status: 'FAILED', diagnosticCode: 'DUPLICATE_SUBMISSION_BLOCKED', successVerified: false, submitAttempted: false });
  idempotency.set(job.idempotencyKey, Date.now()); setTimeout(() => idempotency.delete(job.idempotencyKey), 24 * 60 * 60 * 1000).unref();
  const timeoutMs = Math.min(Math.max(Number(job.timeoutMs) || 25_000, 1_000), 25_000);
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    // Page JS errors, captured from page creation (not just from the
    // click): a form whose handler throws — or whose setup script fails
    // during load — submits nothing and shows no validation error, the
    // exact silent block the last retest could not explain. Messages
    // only, capped and truncated; never stacks (they can carry paths).
    const pageErrors = [];
    const recordPageError = (text) => {
      if (pageErrors.length < 3 && typeof text === 'string' && text) {
        const trimmed = text.slice(0, 200);
        // Chromium logs failed network responses as console errors; the
        // posts evidence already reports backend statuses, so that noise
        // is skipped. Identical messages (e.g. the same handler throwing
        // on both attempts) are recorded once.
        if (trimmed.startsWith('Failed to load resource')) return;
        if (!pageErrors.includes(trimmed)) pageErrors.push(trimmed);
      }
    };
    page.on('pageerror', (err) => { try { recordPageError(String(err?.message || err)); } catch { /* ignore */ } });
    page.on('console', (msg) => { try { if (msg.type() === 'error') recordPageError(String(msg.text())); } catch { /* ignore */ } });
    await page.goto(job.contactPageUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    const initial = await page.content();
    if (blockedPattern.test(initial)) {
      // Nothing was submitted, so release the key: a retry must be allowed
      // instead of hitting the duplicate gate for 24h.
      idempotency.delete(job.idempotencyKey);
      return send(res, 200, { status: 'CAPTCHA_DETECTED', diagnosticCode: 'CAPTCHA_DETECTED', successVerified: false, submitAttempted: false });
    }
    // Let a late-rendered form appear before filling (catch-guarded: if
    // it never becomes visible, filling below still tries as before).
    await page.locator(job.formSelector).waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});
    // Hydration window: React/Next.js hydration runs right after the
    // page's scripts arrive, so network quiet is a lagging indicator that
    // hydration has (usually) completed. Filling before hydration loses
    // the input events (React state stays empty) even though the DOM
    // looks filled — the guard below then cannot see the problem. Best
    // effort with a cap: a page that never goes quiet must not stall
    // the submission.
    await page.waitForLoadState('load', { timeout: 5_000 }).catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => {});
    // Hydration-quiet wait: React/Next.js hydration re-renders the page
    // (a burst of DOM mutations) and only then is the form's state live.
    // A fixed delay cannot adapt — too short for a slow page, wasteful
    // for a fast one — so wait until the DOM has been quiet for 1.5s
    // continuously, capped at 8s. Fast pages resolve in ~1.5s (faster
    // than the old fixed 3.5s); a page hydrating at ~10-12s is still
    // caught, because the first fill now happens AFTER hydration instead
    // of racing it. Best effort: a page that never quiets still proceeds
    // to the guard + retry below, which remain the backstop.
    await page.evaluate(() => new Promise((resolve) => {
      let quietTimer = setTimeout(() => { observer.disconnect(); resolve(); }, 1500);
      const observer = new MutationObserver(() => {
        clearTimeout(quietTimer);
        quietTimer = setTimeout(() => { observer.disconnect(); resolve(); }, 1500);
      });
      observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
      setTimeout(() => { observer.disconnect(); resolve(); }, 8000);
    })).catch(() => {});
    // Fill by element type, extracted so the hydration guard below can
    // re-fill exactly the same way: plain fill() throws on <select>,
    // checkbox and radio inputs, so forms containing them failed every
    // submission even though the app maps values for them. Detect the
    // type at runtime (the job carries no type) and use the matching
    // Playwright action.
    const fillOne = async (field) => {
      if (!safeSelector(field.selector)) throw new Error('Unsafe selector');
      const locator = page.locator(field.selector);
      const tag = await locator.evaluate((el) => el.tagName.toLowerCase(), undefined, { timeout: 5_000 }).catch(() => '');
      if (tag === 'select') {
        const value = String(field.value);
        // Short timeouts are essential: without them a non-matching label
        // or value makes selectOption wait its 30s default before throwing,
        // twice over, which blows past the caller's 20s timeout — the caller
        // then retries and hits the idempotency gate (409) while the first
        // attempt is still running. A miss must fail fast.
        const byLabel = await locator.selectOption({ label: value }, { timeout: 3_000 }).catch(() => false);
        if (!byLabel) await locator.selectOption(value, { timeout: 3_000 }).catch(() => {});
        // If neither matched, leave the default option and continue: failing
        // the whole message over one dropdown is worse than submitting
        // with the default, and verification below still judges the outcome.
      } else if (tag === 'input') {
        const type = await locator.evaluate((el) => (el.type || '').toLowerCase(), undefined, { timeout: 5_000 }).catch(() => '');
        if (type === 'checkbox' || type === 'radio') {
          // .first(): radio groups share one name selector, so the
          // locator resolves to every button in the group and a plain
          // check() throws a strict-mode violation (silently skipped
          // below). The mapper only ever checks the first button in a
          // group, so the first match is the intended one.
          if (String(field.value).toLowerCase() === 'true') await locator.first().check({ timeout: 5_000 }).catch(() => {});
        } else {
          // Clear-then-fill (React value-tracker trap): a controlled
          // input's onChange fires only when React sees the value
          // CHANGE. A pre-hydration fill sets the DOM value, hydration
          // then snapshots that filled value as "current", and every
          // later same-value fill changes nothing — so onChange never
          // fires, state stays empty, and client validation fails no
          // matter how many attempts run (the contactreachout failure:
          // DOM 5/5 filled, state empty, attempts 3). Clearing first
          // forces a real change (filled -> empty -> value), so React
          // registers the value. On an already-empty input the clear
          // is a harmless no-op.
          await locator.fill('', { timeout: 5_000 }).catch(() => {});
          await locator.fill(String(field.value), { timeout: 5_000 });
        }
      } else {
        await locator.fill('', { timeout: 5_000 }).catch(() => {});
        await locator.fill(String(field.value), { timeout: 5_000 });
      }
    };
    // Visibility gate: fields on later wizard steps or behind a
    // conditional reveal (e.g. a sub-field shown only after a topic
    // select) exist in the DOM but are hidden at fill time. Filling a
    // hidden element times out and used to abort the whole submission;
    // instead, skip hidden fields here and retry them below as they are
    // revealed. isVisible with no timeout returns immediately.
    const isFieldVisible = async (field) => {
      try { return await page.locator(field.selector).isVisible(); } catch { return false; }
    };
    const skippedFields = [];
    for (const field of job.fields) {
      try {
        if (!(await isFieldVisible(field))) { skippedFields.push(field); continue; }
        await fillOne(field);
      } catch (error) {
        // Preserve the old behavior: an unsafe selector is a 400, any
        // other fill failure aborts into the outer catch (key released).
        if (error instanceof Error && error.message === 'Unsafe selector') return send(res, 400, { error: 'Unsafe selector' });
        throw error;
      }
    }
    // Conditional reveal pass: a select/radio change above may have
    // revealed fields that were hidden at fill time (topic → sub-topic,
    // country → state). Fill them as they appear, up to a shared 3s
    // deadline. Fields still hidden stay skipped — they are not part of
    // the submittable form, and must not abort it.
    if (skippedFields.length > 0) {
      const deadline = Date.now() + 3000;
      let remaining = [...skippedFields];
      while (remaining.length > 0 && Date.now() < deadline) {
        const stillHidden = [];
        for (const field of remaining) {
          if (await isFieldVisible(field)) await fillOne(field).catch(() => {});
          else stillHidden.push(field);
        }
        remaining = stillHidden;
        if (remaining.length > 0) await page.waitForTimeout(300);
      }
    }
    // Hydration guard: React/Next.js pages re-render after load with
    // their initial (empty) state, which can clear just-filled inputs
    // before submit — the form then fails client validation and never
    // posts, while the worker reports a verification failure. Read the
    // values back; if hydration cleared any, re-fill. Re-fills are
    // best-effort: a failed re-fill must not abort a submit that might
    // still work, so verification below remains the judge.
    const readValue = async (field) => {
      try {
        const locator = page.locator(field.selector);
        const tag = await locator.evaluate((el) => el.tagName.toLowerCase(), undefined, { timeout: 2_000 }).catch(() => '');
        if (tag === 'input') {
          const type = await locator.evaluate((el) => (el.type || '').toLowerCase(), undefined, { timeout: 2_000 }).catch(() => '');
          if (type === 'checkbox' || type === 'radio') {
            const checked = await locator.first().isChecked({ timeout: 2_000 }).catch(() => false);
            return checked ? 'true' : 'false';
          }
        }
        return await locator.inputValue({ timeout: 2_000 }).catch(() => null);
      } catch { return null; }
    };
    // A value counts as stuck when present. Text inputs count when
    // non-empty (a page formatter may trim without clearing);
    // checkbox/radio must match exactly. Selects report the option value
    // while the job may carry the label, so any non-empty selection
    // counts as stuck.
    const valueStuck = async (field) => {
      const current = await readValue(field);
      if (current === null || current === undefined || current === '') return false;
      const want = String(field.value).toLowerCase();
      if (current === 'true' || current === 'false') return current === want;
      return true;
    };
    // Guard only the fields visible at guard time: a hidden field's
    // value is not part of the submittable form, and re-filling it
    // would burn a 5s fill timeout per guard round for nothing.
    const guardFields = [];
    for (const field of job.fields) {
      if (await isFieldVisible(field)) guardFields.push(field);
    }
    for (let round = 0; round < 3; round++) {
      await page.waitForTimeout(round === 0 ? 800 : 1000);
      const cleared = [];
      for (const field of guardFields) {
        if (!(await valueStuck(field))) cleared.push(field);
      }
      // Require TWO consecutive clean reads: a single clean read right
      // after filling cannot catch input events lost before hydration
      // (DOM filled, React state empty), because the clearing re-render
      // may not have run yet. The second read, a second later, catches it.
      if (cleared.length === 0 && round >= 1) break;
      for (const field of cleared) {
        await fillOne(field).catch(() => {});
      }
    }
    const form = page.locator(job.formSelector);
    // A plain <button> without a type attribute is a submit button in HTML,
    // but the old selector only matched explicit submit buttons, so forms
    // with a bare <button>Send</button> timed out here. Try explicit submit
    // controls first, then bare buttons, then any button, then a native
    // form submit as a last resort.
    // Capture form-submission responses BEFORE the click: a fetch/XHR form
    // may be accepted by the backend (2xx + success body) without ever
    // rendering a thank-you string into the page, which the page-text
    // check below would then misreport as FAILED. Only same-origin or
    // form-action POST/PUT/PATCH responses qualify, so unrelated
    // third-party beacons (which often return {success:true}) cannot
    // verify a submission. Bodies are read eagerly: after a navigation
    // they may no longer be available.
    const pageOrigin = (() => { try { return new URL(page.url()).origin; } catch { return ''; } })();
    const actionUrl = (() => { try { return job.formAction ? new URL(job.formAction, page.url()).href : ''; } catch { return ''; } })();
    // Form-post discriminator: a POST is the form's submission only if
    // its body carries a submitted field value, or it targets the
    // form's action URL exactly (native submits). Origin alone is NOT
    // enough: a site's own tracking beacons are same-origin, so they
    // used to (a) stop the retry loop (a request "left the browser"),
    // (b) pollute the posts evidence, and (c) — if their body ever
    // contained {success:true} — FALSELY verify delivery. Bodies may
    // be URL-encoded (form posts) or JSON; check raw, encoded and
    // space-as-plus variants. Values shorter than 8 chars are too
    // generic to match on ('true', '1') and are skipped. This also
    // lets genuine cross-origin form backends count (their POSTs carry
    // the values), which the old origin filter wrongly excluded.
    const matchValues = job.fields.map((f) => String(f.value ?? '')).filter((v) => v.length >= 8);
    const bodyCarriesFieldValue = (body) => {
      if (typeof body !== 'string' || !body) return false;
      return matchValues.some((v) => {
        if (body.includes(v)) return true;
        try { if (body.includes(encodeURIComponent(v))) return true; } catch { /* ignore */ }
        if (body.includes(v.replace(/ /g, '+'))) return true;
        return false;
      });
    };
    const isFormPost = (request) => {
      try {
        if (actionUrl && request.url() === actionUrl) return true;
        let postData = null;
        try { postData = request.postData(); } catch { /* ignore */ }
        return bodyCarriesFieldValue(postData);
      } catch { return false; }
    };
    const isSameOriginOrAction = (url) => {
      try { if (new URL(url).origin === pageOrigin) return true; } catch { /* ignore */ }
      return Boolean(actionUrl && url === actionUrl);
    };
    const submissionResponses = [];
    // Diagnostic evidence: every FORM post (any status), so a FAILED
    // result can say whether the form posted at all and what the
    // backend answered. Paths only, never query strings (they can
    // carry tokens); bodies stay out of this list entirely.
    const submissionPosts = [];
    // Same-origin non-form posts (tracking beacons): recorded
    // separately so the report can tell them apart from form posts.
    const otherPosts = [];
    const onResponse = async (response) => {
      try {
        const method = (response.request().method() || '').toUpperCase();
        if (method !== 'POST' && method !== 'PUT' && method !== 'PATCH') return;
        const url = response.url();
        const status = response.status();
        if (!isFormPost(response.request())) {
          if (isSameOriginOrAction(url) && otherPosts.length < 3) {
            let path = url;
            try { path = new URL(url).pathname; } catch { /* keep raw url */ }
            otherPosts.push({ method, status, path });
          }
          return;
        }
        if (submissionPosts.length < 5) {
          let path = url;
          try { path = new URL(url).pathname; } catch { /* keep raw url */ }
          submissionPosts.push({ method, status, path });
        }
        if (status < 200 || status >= 300) return;
        let body = '';
        try { body = (await response.text()).slice(0, 50_000); } catch { /* body unavailable */ }
        submissionResponses.push(body);
      } catch { /* evidence collection must never break the submission */ }
    };
    page.on('response', onResponse);
    // Last-mile re-fill: the guard's reads cannot catch input events
    // lost before hydration (DOM filled, React state empty), and
    // hydration may complete after the guard's last read. Re-filling
    // every field immediately before the click gives the values their
    // best chance to land post-hydration; the click follows at once so
    // no re-render can intervene. Best-effort per field: a failed
    // re-fill must not abort a submit that might still work. Visible
    // fields only — a hidden field's fill would burn a 5s timeout.
    for (const field of job.fields) {
      if (!(await isFieldVisible(field))) continue;
      await fillOne(field).catch(() => {});
    }
    // Requests sent (vs responses received): the retry loop below is
    // safe ONLY when no FORM request left the browser. A response
    // listener fires when the response arrives, so a slow backend would
    // look like "nothing sent" and a second click would double-send.
    // Requests are recorded the moment they are sent, whatever the
    // backend does. Only FORM posts (value-matching, see above) count
    // here: a tracking beacon must not stop retries, or a form that
    // would post on a later attempt is never given the chance. The
    // residual double-send corner — a form that posts with fully
    // transformed values (unrecognizable) AND renders no success signal
    // AND does not navigate — is mitigated by the mini-poll success
    // checks, which stop the loop the moment any confirmation appears.
    const submissionRequests = [];
    const onRequest = (request) => {
      try {
        const method = (request.method() || '').toUpperCase();
        if (method !== 'POST' && method !== 'PUT' && method !== 'PATCH') return;
        if (!isFormPost(request)) return;
        if (submissionRequests.length < 5) {
          let path = request.url();
          try { path = new URL(request.url()).pathname; } catch { /* keep raw url */ }
          submissionRequests.push({ method, path });
        }
      } catch { /* evidence collection must never break the submission */ }
    };
    page.on('request', onRequest);
    const stopListening = () => { page.off('response', onResponse); page.off('request', onRequest); };
    // Submit-button fallback chain (extracted so a safe retry can click
    // exactly the same way): explicit submit controls first, then bare
    // buttons, then any button, then a native form submit.
    // Multi-step forms (wizards): only the current step is visible, with
    // a Next/Continue button and no visible submit button. Clicking Next
    // reveals the next step; re-fill newly visible mapped fields, then
    // repeat (max 3 steps) until a submit button appears. A hidden submit
    // button must not be clicked (the old code timed out on it); only a
    // VISIBLE submit button ends the walk. If no Next button exists,
    // fall back to the old chain (any button / native submit), whose
    // click is catch-guarded so a dead fallback still yields a FAILED
    // with evidence instead of a bare error.
    const clickSubmit = async () => {
      for (let step = 0; step < 3; step++) {
        const submit = form.locator('button[type="submit"], input[type="submit"], button:not([type])');
        for (let i = 0; i < await submit.count(); i++) {
          if (await submit.nth(i).isVisible().catch(() => false)) {
            await submit.nth(i).click({ timeout: 5_000 });
            return;
          }
        }
        const nextButtons = form.locator('button').filter({ hasText: /next|continue/i });
        let clickedNext = false;
        for (let i = 0; i < await nextButtons.count(); i++) {
          if (await nextButtons.nth(i).isVisible().catch(() => false)) {
            await nextButtons.nth(i).click({ timeout: 5_000 });
            clickedNext = true;
            break;
          }
        }
        if (!clickedNext) break;
        await page.waitForTimeout(1000);
        for (const field of job.fields) {
          if (await isFieldVisible(field)) await fillOne(field).catch(() => {});
        }
      }
      const anyButton = form.locator('button');
      if (await anyButton.count() > 0) {
        await anyButton.first().click({ timeout: 5_000 }).catch(() => {});
      } else {
        await form.evaluate((el) => { if (el.requestSubmit) el.requestSubmit(); else el.submit(); }).catch(() => {});
      }
    };
    const verified = (confirmationMessage) => send(res, 200, { status: 'SUCCESS', diagnosticCode: 'WORKER_SUCCESS_VERIFIED', confirmationMessage, successVerified: true, submitAttempted: true, fieldsFilledCount: job.fields.length });
    const captchaResult = () => send(res, 200, { status: 'CAPTCHA_DETECTED', diagnosticCode: 'CAPTCHA_DETECTED', successVerified: false, submitAttempted: true });
    // One verification check across all three signal kinds. Returns
    // CAPTCHA (fail-closed, first), a success confirmation, or NONE.
    const checkVerification = async () => {
      const evidence = await page.content().catch(() => '');
      if (blockedPattern.test(evidence)) return { kind: 'CAPTCHA' };
      // 1. Network evidence: the site's own backend accepted the submission.
      for (const body of submissionResponses) {
        let jsonSuccess = false;
        try { const parsed = JSON.parse(body); jsonSuccess = jsonIndicatesSuccess(parsed); } catch { /* not JSON */ }
        if (jsonSuccess) return { kind: 'SUCCESS', confirmation: 'JSON success in form submission response' };
        const bodyMatch = body.match(successPattern);
        if (bodyMatch) return { kind: 'SUCCESS', confirmation: bodyMatch[0] };
      }
      // 2/3. Page-text evidence only counts once a form POST actually
      // left the browser. Without this gate, static page copy verifies
      // a submission that never happened: a contact page's intro ("fill
      // the form and we'll be in touch"), a footer/testimonial ("Thank
      // you for visiting"), or a hidden success div would match on the
      // first check even when the click died in validation. A genuine
      // submit always satisfies the gate — form POSTs are tracked
      // precisely (form action URL or a body carrying a mapped field
      // value) — so this only removes false positives, never real ones.
      if (submissionRequests.length > 0) {
        // 2. Page-text evidence (unchanged behavior).
        const match = evidence.match(successPattern);
        if (match) return { kind: 'SUCCESS', confirmation: match[0] };
        // 3. Visible-text evidence (phrases, visible text only).
        let visibleText = '';
        try { visibleText = await page.evaluate(() => (document.body ? document.body.innerText : '') || ''); } catch { /* ignore */ }
        const visibleMatch = visibleText.match(visibleSuccessPattern);
        if (visibleMatch) return { kind: 'SUCCESS', confirmation: visibleMatch[0] };
      }
      return { kind: 'NONE' };
    };
    // Attempt loop (max 3): hydration time is unknowable from outside
    // — a quiet DOM does not prove hydration is done (a bundle still
    // downloading mutates nothing), and a fixed delay cannot cover an
    // arbitrarily slow page. So instead of predicting hydration, space
    // attempts ~3s apart: attempt 1 lands early, later attempts land
    // after progressively more load time, and whichever attempt lands
    // post-hydration succeeds. The loop stops the moment any FORM
    // request leaves the browser (it may still deliver — never click
    // twice on an in-flight submission), and the full poll below
    // judges it.
    // One attempt's click dying in client validation is the classic
    // pre-hydration case (DOM filled, React state empty); by a later
    // attempt hydration has completed, so a fresh fill + immediate
    // click lands on a live form.
    let attemptsMade = 0;
    let finalFields = [];
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) {
        await page.waitForTimeout(1000);
        for (const field of job.fields) {
          if (!(await isFieldVisible(field))) continue;
          await fillOne(field).catch(() => {});
        }
      }
      attemptsMade = attempt + 1;
      await clickSubmit();
      // Submit-time truth for diagnostics: after wizard steps, only the
      // fields visible at the actual submit count (earlier steps'
      // fields are hidden now). Reassigned after each attempt's click.
      finalFields = [];
      for (const field of job.fields) {
        if (!(await isFieldVisible(field))) continue;
        const stuck = await valueStuck(field).catch(() => false);
        finalFields.push({ selector: field.selector, stuck });
      }
      // Mini-poll: fast successes and captchas return at once instead
      // of waiting out a fixed delay.
      for (let waited = 0; waited <= 2000; waited += 500) {
        if (waited > 0) await page.waitForTimeout(500);
        const check = await checkVerification();
        if (check.kind === 'CAPTCHA') { stopListening(); return captchaResult(); }
        if (check.kind === 'SUCCESS') { stopListening(); return verified(check.confirmation); }
      }
      if (submissionRequests.length > 0) break;
    }
    const attempts = attemptsMade;
    // Full poll for a success signal: slow backends (serverless cold
    // start + email round-trip) can take seconds after the click, and a
    // single early check would misreport those genuine deliveries as
    // FAILED. Fast forms return on an early poll. 8s still covers the
    // slow backends seen live (4s API, ~6.5s cold start). With the
    // quiet wait above, attempt 1 now lands post-hydration, so the
    // common case succeeds on an early poll and the combined budget
    // stays inside the caller's timeout; pathological slowness degrades
    // to a client-timeout REVIEW, never a false success.
    for (let waited = 0; waited <= 8000; waited += 500) {
      if (waited > 0) await page.waitForTimeout(500);
      const check = await checkVerification();
      if (check.kind === 'CAPTCHA') { stopListening(); return captchaResult(); }
      if (check.kind === 'SUCCESS') { stopListening(); return verified(check.confirmation); }
    }
    stopListening();
    // Diagnostic evidence for the next campaign report: without it a
    // FAILED row cannot distinguish "no POST fired" (fill/validation
    // problem) from "backend answered 503" (site problem) — the exact
    // distinction the last retest could not make. Prefer the FORM's own
    // visible text (inline validation errors render inside/near the
    // form); fall back to the page body. Visible text only (never
    // scripts), whitespace-collapsed, truncated.
    let pageSnippet = '';
    try {
      const text = await page.evaluate((formSelector) => {
        let formEl = null;
        try { formEl = document.querySelector(formSelector); } catch { /* Playwright-only selectors (e.g. :nth-match) are not valid here */ }
        const target = formEl || document.body;
        return (target ? target.innerText : '') || '';
      }, job.formSelector);
      pageSnippet = text.replace(/\s+/g, ' ').trim().slice(0, 300);
    } catch { /* ignore */ }
    const stuckCount = finalFields.filter((f) => f.stuck).length;
    // Plain-words "why" for the campaign report: raw evidence alone
    // (posts/attempts/fields) does not say why a send failed, and the
    // report must. One sentence, chosen from the evidence in order of
    // informativeness — never a guess beyond what was observed.
    let diagnosticSummary;
    const failedPost = submissionPosts.find((p) => p.status >= 500);
    const anyPost = submissionPosts[0];
    if (failedPost) {
      diagnosticSummary = `The form posted but the site's backend answered ${failedPost.status} — a site-side error, not a form problem.`;
    } else if (anyPost) {
      diagnosticSummary = `The form posted (status ${anyPost.status}) but no success confirmation was seen — the message may still have been received; check the site's inbox.`;
    } else if (submissionRequests.length > 0) {
      diagnosticSummary = 'The form posted but the backend never answered within the wait — delivery unconfirmed.';
    } else if (otherPosts.length > 0) {
      diagnosticSummary = 'No form submission was seen — only unrelated requests (e.g. tracking) left the browser.';
    } else if (pageErrors.length > 0) {
      diagnosticSummary = `Page JavaScript errors were seen (first: "${pageErrors[0]}") — the form's handler may have failed before posting.`;
    } else if (/must be at least|is required|please fill|invalid/i.test(pageSnippet)) {
      diagnosticSummary = "The site's own validation rejected the submission — the form read its fields as empty.";
    } else {
      diagnosticSummary = 'No form request left the browser — the submit click did not reach the site\'s handler.';
    }
    return send(res, 200, {
      status: 'FAILED', diagnosticCode: 'SUCCESS_VERIFICATION_FAILED', confirmationMessage: undefined, successVerified: false, submitAttempted: true, fieldsFilledCount: job.fields.length,
      diagnosticEvidence: {
        diagnosticSummary,
        posts: submissionPosts,
        otherPosts,
        requestsSent: submissionRequests.length,
        attempts,
        pageErrors,
        fieldsStuck: `${stuckCount}/${finalFields.length}`,
        clearedFieldSelectors: finalFields.filter((f) => !f.stuck).map((f) => f.selector),
        pageSnippet,
      },
    });
  } catch (error) {
    // The job never reached submit (fill/click/timeout failure), so release
    // the key: otherwise the caller's retry — and every retry for 24h —
    // returns 409 DUPLICATE_SUBMISSION_BLOCKED for a message that never
    // went out. Keys are kept only when submit was actually attempted, so
    // a real delivery can never be sent twice.
    idempotency.delete(job.idempotencyKey);
    return send(res, 200, { status: 'FAILED', diagnosticCode: 'BROWSER_WORKER_FAILURE', errorMessage: error instanceof Error ? error.message : 'Worker failure', successVerified: false, submitAttempted: false });
  } finally { await browser?.close().catch(() => {}); }
}).listen(port, () => console.log(`Browser worker listening on ${port}`));
