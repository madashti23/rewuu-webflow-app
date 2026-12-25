/**
 * Rewuu Feedback Forms — Webflow Data Client (Cloudflare Worker, zero dependencies).
 *
 * Routes:
 *   GET  /health             JSON health check
 *   GET  /                   landing page
 *   GET  /oauth/start        CSRF state cookie + redirect to Webflow OAuth
 *   GET  /oauth/callback     state check, code exchange, lists authorized sites
 *   POST /api/embed-config   authenticated, validated script-free embed snippet
 */

export const SERVICE_NAME = 'rewuu-webflow-app';
export const APP_NAME = 'Rewuu Feedback Forms';
export const PUBLISHER_NAME = 'Rewuu';
export const CATEGORY = 'AI customer feedback software';

export const REWUU_SITE_URL = 'https://rewuu.com';
export const REWUU_PRIVACY_URL = 'https://rewuu.com/privacy';
export const REWUU_TERMS_URL = 'https://rewuu.com/terms';
export const SUPPORT_EMAIL = 'madashti23@gmail.com';

export const WEBFLOW_AUTHORIZE_URL = 'https://webflow.com/oauth/authorize';
export const WEBFLOW_TOKEN_URL = 'https://api.webflow.com/oauth/access_token';
export const WEBFLOW_SITES_URL = 'https://api.webflow.com/v2/sites';
export const WEBFLOW_SCOPES = ['sites:read', 'custom_code:write', 'forms:read'];

export const STATE_COOKIE = 'rewuu_wf_state';
export const STATE_COOKIE_PATH = '/oauth';

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

const PAGE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const PAGE_STYLE = `
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
         background: #f6f7fb; color: #16181d; line-height: 1.55; }
  main { max-width: 720px; margin: 0 auto; padding: 48px 20px 64px; }
  .card { background: #fff; border: 1px solid #e4e6eb; border-radius: 18px; padding: 32px;
          box-shadow: 0 12px 32px rgba(20, 24, 40, 0.06); }
  h1 { margin: 0 0 12px; font-size: 28px; line-height: 1.2; letter-spacing: -0.02em; }
  h2 { margin: 26px 0 10px; font-size: 18px; line-height: 1.3; }
  p { margin: 0 0 14px; color: #3a3f4b; }
  ul, ol { margin: 0 0 18px; padding-left: 20px; color: #3a3f4b; }
  li { margin-bottom: 6px; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px;
         background: #f2f3f7; border-radius: 5px; padding: 1px 5px; overflow-wrap: anywhere; }
  .btn { display: inline-block; margin: 10px 8px 6px 0; padding: 12px 20px; border-radius: 12px;
         border: 1px solid #d0d5dd; background: #fff; color: #16181d; font-weight: 600; font-size: 15px;
         text-decoration: none; }
  .btn.primary { background: #08090a; border-color: #08090a; color: #f7f8f8; }
  .muted { color: #6b7280; font-size: 14px; }
  .brand { display: inline-flex; align-items: center; gap: 10px; margin-bottom: 18px; font-weight: 700; color: #16181d; }
  .brand-badge { display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px;
                 border-radius: 9px; background: #08090a; color: #f7f8f8; font-weight: 800; font-size: 16px; }
  .sites { list-style: none; padding-left: 0; }
  .sites li { border: 1px solid #e4e6eb; border-radius: 12px; padding: 12px 14px; margin-bottom: 10px; }
  .sites strong { display: block; color: #16181d; }
  .footer { margin-top: 26px; padding-top: 18px; border-top: 1px solid #e4e6eb; }
  .footer a { color: #4338ca; text-decoration: none; margin-right: 16px; font-size: 14px; }
  .footer a:hover { text-decoration: underline; }
`;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function html(markup, status = 200, extraHeaders = {}) {
  const headers = new Headers({
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-security-policy': PAGE_CSP,
  });
  for (const [key, value] of Object.entries(extraHeaders)) headers.set(key, value);
  return new Response(markup, { status, headers });
}

function redirect(location, extraHeaders = {}) {
  const headers = new Headers({
    location,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  for (const [key, value] of Object.entries(extraHeaders)) headers.set(key, value);
  return new Response(null, { status: 302, headers });
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function randomHex(bytes = 16) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}

function safeEqual(a, b) {
  const x = String(a ?? '');
  const y = String(b ?? '');
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

function readCookie(header, name) {
  const raw = String(header ?? '');
  for (const part of raw.split(';')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    if (trimmed.slice(0, eq) === name) return trimmed.slice(eq + 1);
  }
  return '';
}

function stateCookie(value, maxAge) {
  return `${STATE_COOKIE}=${value}; Path=${STATE_COOKIE_PATH}; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

function pageShell({ title, body, description = '' }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
${description ? `<meta name="description" content="${escapeHtml(description)}">` : ''}
<style>${PAGE_STYLE}</style>
</head>
<body>
<main>
<div class="card">
<header class="brand"><span class="brand-badge" aria-hidden="true">R</span><span>${escapeHtml(PUBLISHER_NAME)}</span></header>
${body}
<div class="footer">
<a href="${REWUU_SITE_URL}">Rewuu</a>
<a href="${REWUU_PRIVACY_URL}">Privacy</a>
<a href="${REWUU_TERMS_URL}">Terms</a>
</div>
</div>
</main>
</body>
</html>`;
}

function errorPage(title, message, status, extraHeaders = {}) {
  return html(
    pageShell({
      title: `${title} — ${APP_NAME}`,
      body: `<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(message)}</p>
<a class="btn primary" href="/oauth/start">Try again</a>
<a class="btn" href="/">Back to ${escapeHtml(APP_NAME)}</a>`,
    }),
    status,
    extraHeaders,
  );
}

function landingPage() {
  return pageShell({
    title: `${APP_NAME} — ${CATEGORY}`,
    description: `${APP_NAME} is AI customer feedback software that adds adaptive feedback forms to your Webflow site.`,
    body: `<h1>${escapeHtml(APP_NAME)}</h1>
<p><strong>AI customer feedback software</strong> that adds adaptive feedback forms to your Webflow site.</p>
<p>Connect your Webflow site with OAuth, then place your published Rewuu form link in a script-free button or link. Customers answer in their own words, and Rewuu asks follow-up questions based on what they write. Your team reads every conversation in your Rewuu inbox.</p>
<a class="btn primary" href="/oauth/start">Connect Webflow</a>
<a class="btn" href="${REWUU_SITE_URL}">Open Rewuu</a>
<h2>How it works</h2>
<ol>
<li>Connect the Webflow site where you want to add a feedback form.</li>
<li>Publish a form in Rewuu and copy its public link.</li>
<li>Add a script-free link or button to your site through Webflow Custom Code.</li>
</ol>
<p class="muted">The app adds no tracking scripts. You can remove it from your Webflow workspace at any time.</p>`,
  });
}

function formatSite(site) {
  if (!site || typeof site !== 'object') return '';
  const name = site.displayName || site.shortName || 'Webflow site';
  const shortName = site.shortName ? `${site.shortName}.webflow.io` : '';
  const id = site.id || '';
  const meta = [shortName, id].filter(Boolean).map(escapeHtml).join(' · ');
  return `<li><strong>${escapeHtml(name)}</strong>${meta ? `<span class="muted">${meta}</span>` : ''}</li>`;
}

function connectedPage(sites, note = '') {
  const list = Array.isArray(sites) ? sites : [];
  const siteMarkup = list.length
    ? `<ul class="sites">${list.slice(0, 50).map(formatSite).join('')}</ul>`
    : `<p class="muted">No sites were returned for this authorization.</p>`;
  return pageShell({
    title: `Connected — ${APP_NAME}`,
    body: `<h1>Webflow connected</h1>
<p>${escapeHtml(APP_NAME)} is now authorized for the Webflow workspace you approved.</p>
${note ? `<p class="muted">${escapeHtml(note)}</p>` : ''}
<h2>Authorized sites</h2>
${siteMarkup}
<h2>Add a feedback form to your site</h2>
<ol>
<li>In Rewuu, publish a feedback form and copy its public link. It starts with <code>https://rewuu.com/f/</code>.</li>
<li>In Webflow, open the site you connected and add the link or button through Custom Code.</li>
<li>Paste a script-free snippet such as <code>&lt;a href="https://rewuu.com/f/your-form"&gt;Share feedback&lt;/a&gt;</code>.</li>
<li>Publish the site, open it, and send a first response to confirm the form opens.</li>
</ol>
<a class="btn primary" href="${REWUU_SITE_URL}">Open Rewuu</a>
<a class="btn" href="/oauth/start">Connect another site</a>`,
  });
}

export function validateFormUrl(value) {
  if (typeof value !== 'string') return { ok: false, error: 'form_url must be a string' };
  const raw = value.trim();
  if (!raw) return { ok: false, error: 'form_url is required' };
  if (raw.length > 2048) return { ok: false, error: 'form_url is too long' };
  let url;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: 'form_url must be a valid URL' };
  }
  if (url.protocol !== 'https:') return { ok: false, error: 'form_url must use https' };
  if (url.hostname !== 'rewuu.com') return { ok: false, error: 'form_url must use the rewuu.com host' };
  if (url.port || url.username || url.password) {
    return { ok: false, error: 'form_url must not include a port or user details' };
  }
  if (!/^\/f\/[A-Za-z0-9][A-Za-z0-9._~-]{0,199}$/.test(url.pathname)) {
    return { ok: false, error: 'form_url must point to a form link under https://rewuu.com/f/' };
  }
  return { ok: true, url: url.toString() };
}

export function buildEmbedSnippet(formUrl, label = 'Share feedback') {
  const text = label && label.trim() ? label.trim() : 'Share feedback';
  return `<a class="rewuu-feedback-button" href="${escapeHtml(formUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:12px 20px;border-radius:10px;background:#08090a;color:#f7f8f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;font-weight:600;text-decoration:none;">${escapeHtml(text)}</a>`;
}

function redirectUriFor(env, requestUrl) {
  const configured = env.REDIRECT_URI;
  if (typeof configured === 'string' && configured.trim()) return configured.trim();
  const url = new URL(requestUrl);
  url.pathname = '/oauth/callback';
  url.search = '';
  url.hash = '';
  return url.toString();
}

function jsonError(status, error, description) {
  return json({ ok: false, error, description }, status);
}

export function createWorker({ fetchImpl = (...args) => fetch(...args) } = {}) {
  async function handleOAuthStart(request, env) {
    const clientId = env.WEBFLOW_CLIENT_ID;
    if (typeof clientId !== 'string' || !clientId.trim()) {
      return errorPage('Connection unavailable', 'Webflow sign-in is not available right now. Please try again later.', 503);
    }
    const state = randomHex(16);
    const authorize = new URL(WEBFLOW_AUTHORIZE_URL);
    authorize.searchParams.set('response_type', 'code');
    authorize.searchParams.set('client_id', clientId.trim());
    authorize.searchParams.set('redirect_uri', redirectUriFor(env, request.url));
    authorize.searchParams.set('scope', WEBFLOW_SCOPES.join(' '));
    authorize.searchParams.set('state', state);
    return redirect(authorize.toString(), {
      'set-cookie': stateCookie(state, 600),
    });
  }

  async function handleOAuthCallback(request, env) {
    const clear = { 'set-cookie': stateCookie('', 0) };
    const url = new URL(request.url);
    const error = url.searchParams.get('error');
    if (error) {
      return errorPage('Connection cancelled', 'Webflow authorization was not completed. You can try again whenever you are ready.', 400, clear);
    }
    const state = url.searchParams.get('state') || '';
    const cookieState = readCookie(request.headers.get('cookie'), STATE_COOKIE);
    if (!state || !cookieState || !safeEqual(state, cookieState)) {
      return errorPage('Connection expired', 'This sign-in link is invalid or has expired. Start the connection again.', 400, clear);
    }
    const code = url.searchParams.get('code') || '';
    if (!code) {
      return errorPage('Missing approval', 'Webflow did not return an authorization code. Please try again.', 400, clear);
    }
    const clientId = env.WEBFLOW_CLIENT_ID;
    const clientSecret = env.WEBFLOW_CLIENT_SECRET;
    if (typeof clientId !== 'string' || !clientId.trim() || typeof clientSecret !== 'string' || !clientSecret.trim()) {
      return errorPage('Connection unavailable', 'Webflow sign-in is not available right now. Please try again later.', 503, clear);
    }

    let tokenResponse;
    try {
      tokenResponse = await fetchImpl(WEBFLOW_TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          client_id: clientId.trim(),
          client_secret: clientSecret.trim(),
          code,
          grant_type: 'authorization_code',
          redirect_uri: redirectUriFor(env, request.url),
        }),
      });
    } catch {
      return errorPage('Connection error', 'We could not reach Webflow to finish the connection. Please try again.', 502, clear);
    }

    let tokenData = null;
    try {
      tokenData = await tokenResponse.json();
    } catch {
      tokenData = null;
    }
    const accessToken = tokenResponse.ok && tokenData && typeof tokenData.access_token === 'string'
      ? tokenData.access_token
      : '';
    if (!accessToken) {
      return errorPage('Connection error', 'Webflow did not approve the connection. Please try again.', 502, clear);
    }

    let sites = [];
    let note = '';
    try {
      const sitesResponse = await fetchImpl(WEBFLOW_SITES_URL, {
        method: 'GET',
        headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
      });
      const sitesData = await sitesResponse.json().catch(() => null);
      if (sitesResponse.ok && sitesData) {
        sites = Array.isArray(sitesData) ? sitesData : (Array.isArray(sitesData.sites) ? sitesData.sites : []);
      } else {
        note = 'The connection was saved, but the site list could not be loaded. You can still add a form link manually.';
      }
    } catch {
      note = 'The connection was saved, but the site list could not be loaded. You can still add a form link manually.';
    }

    return html(connectedPage(sites, note), 200, clear);
  }

  return {
    async fetch(request, env = {}) {
      const url = new URL(request.url);
      const path = url.pathname;
      const method = request.method.toUpperCase();

      if (path === '/health') {
        if (method !== 'GET') return json({ ok: false, error: 'method_not_allowed' }, 405);
        return json({ ok: true, service: SERVICE_NAME });
      }

      if (path === '/') {
        if (method !== 'GET') return json({ ok: false, error: 'method_not_allowed' }, 405);
        return html(landingPage());
      }

      if (path === '/oauth/start') {
        if (method !== 'GET') return json({ ok: false, error: 'method_not_allowed' }, 405);
        return handleOAuthStart(request, env);
      }

      if (path === '/oauth/callback') {
        if (method !== 'GET') return json({ ok: false, error: 'method_not_allowed' }, 405);
        return handleOAuthCallback(request, env);
      }

      if (path === '/api/embed-config') {
        if (method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405);
        return handleEmbedConfig(request, env);
      }

      if (path.startsWith('/api/')) return json({ ok: false, error: 'not_found' }, 404);
      return errorPage('Page not found', 'The page you requested does not exist.', 404);
    },
  };
}

async function handleEmbedConfig(request, env) {
  const expected = env.REWUU_SYNC_SECRET;
  if (typeof expected !== 'string' || !expected.trim()) {
    return jsonError(503, 'sync_not_configured', 'The sync secret is not configured on this Worker.');
  }
  const header = request.headers.get('authorization') || '';
  const provided = header.toLowerCase().startsWith('bearer ')
    ? header.slice(7).trim()
    : (request.headers.get('x-rewuu-sync-secret') || '').trim();
  if (!provided || !safeEqual(provided, expected.trim())) {
    return jsonError(401, 'unauthorized', 'A valid sync secret is required.');
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, 'invalid_json', 'Send a JSON body.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonError(400, 'invalid_body', 'Send a JSON object.');
  }
  const checked = validateFormUrl(body.form_url ?? body.url);
  if (!checked.ok) return jsonError(400, 'invalid_form_url', checked.error);

  let label = 'Share feedback';
  if (body.label !== undefined) {
    if (typeof body.label !== 'string') return jsonError(400, 'invalid_label', 'label must be a string');
    if (body.label.length > 80 || /[\u0000-\u001f\u007f]/.test(body.label)) {
      return jsonError(400, 'invalid_label', 'label must be 80 characters or fewer without control characters');
    }
    if (body.label.trim()) label = body.label.trim();
  }

  return json({
    ok: true,
    form_url: checked.url,
    snippet: buildEmbedSnippet(checked.url, label),
  });
}

export default createWorker();
