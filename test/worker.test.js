import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  createWorker,
  buildEmbedSnippet,
  validateFormUrl,
  SERVICE_NAME,
  STATE_COOKIE,
  WEBFLOW_AUTHORIZE_URL,
  WEBFLOW_SCOPES,
  WEBFLOW_SITES_URL,
  WEBFLOW_TOKEN_URL,
} from '../src/index.js';
import { scanPublicCopy } from '../scripts/wording-scan.mjs';

const WORKER_ORIGIN = 'https://rewuu-feedback-forms.madashti23.workers.dev';
const REDIRECT_URI = `${WORKER_ORIGIN}/oauth/callback`;

function makeEnv(overrides = {}) {
  return {
    WEBFLOW_CLIENT_ID: 'client-id-test',
    WEBFLOW_CLIENT_SECRET: 'client-secret-test',
    REDIRECT_URI,
    REWUU_SYNC_SECRET: 'sync-secret-test',
    ...overrides,
  };
}

function request(path, init = {}) {
  return new Request(`${WORKER_ORIGIN}${path}`, init);
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function callbackRequest(state = 'state-value', code = 'code-value', cookieState = state) {
  return request(`/oauth/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`, {
    headers: { cookie: `${STATE_COOKIE}=${cookieState}` },
  });
}

test('GET /health returns the service health payload', async () => {
  const response = await createWorker().fetch(request('/health'), makeEnv());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, service: 'rewuu-webflow-app' });
  assert.equal(SERVICE_NAME, 'rewuu-webflow-app');
});

test('GET / serves the landing page with required links and wording', async () => {
  const response = await createWorker().fetch(request('/'), makeEnv());
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/html/);
  const body = await response.text();
  assert.match(body, /Rewuu Feedback Forms/);
  assert.match(body, /AI customer feedback software/);
  assert.match(body, /href="https:\/\/rewuu\.com"/);
  assert.match(body, /href="https:\/\/rewuu\.com\/privacy"/);
  assert.match(body, /href="https:\/\/rewuu\.com\/terms"/);
  assert.match(body, /href="\/oauth\/start"/);
  assert.doesNotMatch(body, /<script/i);
  assert.deepEqual(scanPublicCopy(body), []);
});

test('GET /oauth/start sets a CSRF state cookie and redirects to Webflow', async () => {
  const response = await createWorker().fetch(request('/oauth/start'), makeEnv());
  assert.equal(response.status, 302);
  const location = new URL(response.headers.get('location'));
  assert.equal(`${location.origin}${location.pathname}`, WEBFLOW_AUTHORIZE_URL);
  assert.equal(location.searchParams.get('response_type'), 'code');
  assert.equal(location.searchParams.get('client_id'), 'client-id-test');
  assert.equal(location.searchParams.get('redirect_uri'), REDIRECT_URI);
  assert.equal(location.searchParams.get('scope'), WEBFLOW_SCOPES.join(' '));
  const state = location.searchParams.get('state');
  assert.match(state, /^[0-9a-f]{32}$/);

  const cookie = response.headers.get('set-cookie');
  assert.match(cookie, new RegExp(`${STATE_COOKIE}=${state}`));
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Path=\/oauth/);
});

test('GET /oauth/start generates a fresh state per request', async () => {
  const worker = createWorker();
  const first = new URL((await worker.fetch(request('/oauth/start'), makeEnv())).headers.get('location'));
  const second = new URL((await worker.fetch(request('/oauth/start'), makeEnv())).headers.get('location'));
  assert.notEqual(first.searchParams.get('state'), second.searchParams.get('state'));
});

test('GET /oauth/start derives the redirect URI when REDIRECT_URI is unset', async () => {
  const response = await createWorker().fetch(request('/oauth/start'), makeEnv({ REDIRECT_URI: undefined }));
  const location = new URL(response.headers.get('location'));
  assert.equal(location.searchParams.get('redirect_uri'), `${WORKER_ORIGIN}/oauth/callback`);
});

test('GET /oauth/start fails closed when WEBFLOW_CLIENT_ID is unset', async () => {
  const response = await createWorker().fetch(request('/oauth/start'), makeEnv({ WEBFLOW_CLIENT_ID: undefined }));
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('location'), null);
  assert.deepEqual(scanPublicCopy(await response.text()), []);
});

test('GET /oauth/callback rejects a state that does not match the cookie', async () => {
  const calls = [];
  const worker = createWorker({ fetchImpl: async (...args) => { calls.push(args); return jsonResponse({}); } });
  const response = await worker.fetch(callbackRequest('state-a', 'code', 'state-b'), makeEnv());
  assert.equal(response.status, 400);
  assert.match(await response.text(), /expired or is invalid|invalid or has expired/i);
  assert.equal(calls.length, 0);
});

test('GET /oauth/callback rejects a missing cookie or missing state', async () => {
  const worker = createWorker();
  const noCookie = await worker.fetch(request('/oauth/callback?code=code&state=state'), makeEnv());
  assert.equal(noCookie.status, 400);
  const noState = await worker.fetch(
    request('/oauth/callback?code=code', { headers: { cookie: `${STATE_COOKIE}=state` } }),
    makeEnv(),
  );
  assert.equal(noState.status, 400);
});

test('GET /oauth/callback rejects a missing code', async () => {
  const worker = createWorker();
  const response = await worker.fetch(
    request('/oauth/callback?state=state-value', { headers: { cookie: `${STATE_COOKIE}=state-value` } }),
    makeEnv(),
  );
  assert.equal(response.status, 400);
  assert.match(await response.text(), /authorization code/i);
});

test('GET /oauth/callback handles a cancelled approval', async () => {
  const worker = createWorker();
  const response = await worker.fetch(request('/oauth/callback?error=access_denied'), makeEnv());
  assert.equal(response.status, 400);
  assert.match(await response.text(), /not completed/i);
});

test('GET /oauth/callback fails closed when client credentials are unset', async () => {
  const worker = createWorker();
  const response = await worker.fetch(callbackRequest(), makeEnv({ WEBFLOW_CLIENT_SECRET: undefined }));
  assert.equal(response.status, 503);
});

test('GET /oauth/callback exchanges the code and lists authorized sites', async () => {
  const calls = [];
  const worker = createWorker({
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (url === WEBFLOW_TOKEN_URL) {
        return jsonResponse({ access_token: 'wf-access-token', token_type: 'Bearer' });
      }
      if (url === WEBFLOW_SITES_URL) {
        assert.equal(init.headers.authorization, 'Bearer wf-access-token');
        return jsonResponse({
          sites: [
            { id: 'site_1', displayName: 'Acme Studio', shortName: 'acme-studio' },
            { id: 'site_2', displayName: 'Beta <Shop>', shortName: 'beta-shop' },
          ],
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    },
  });

  const response = await worker.fetch(callbackRequest('state-value', 'auth-code'), makeEnv());
  assert.equal(response.status, 200);
  const body = await response.text();
  assert.match(body, /Acme Studio/);
  assert.match(body, /acme-studio\.webflow\.io/);
  assert.match(body, /Beta &lt;Shop&gt;/);
  assert.match(body, /Custom Code/);
  assert.match(body, /https:\/\/rewuu\.com\/f\//);
  assert.doesNotMatch(body, /<script/i);
  assert.match(response.headers.get('set-cookie'), new RegExp(`${STATE_COOKIE}=;`));
  assert.match(response.headers.get('set-cookie'), /Max-Age=0/);
  assert.deepEqual(scanPublicCopy(body), []);

  assert.equal(calls.length, 2);
  const tokenCall = calls[0];
  assert.equal(tokenCall.url, WEBFLOW_TOKEN_URL);
  assert.equal(tokenCall.init.method, 'POST');
  assert.deepEqual(JSON.parse(tokenCall.init.body), {
    client_id: 'client-id-test',
    client_secret: 'client-secret-test',
    code: 'auth-code',
    grant_type: 'authorization_code',
    redirect_uri: REDIRECT_URI,
  });
  assert.equal(calls[1].url, WEBFLOW_SITES_URL);
  assert.equal(calls[1].init.method, 'GET');
});

test('GET /oauth/callback accepts an array site response', async () => {
  const worker = createWorker({
    fetchImpl: async (url) => {
      if (url === WEBFLOW_TOKEN_URL) return jsonResponse({ access_token: 'token' });
      return jsonResponse([{ id: 'site_1', displayName: 'Solo Site', shortName: 'solo' }]);
    },
  });
  const response = await worker.fetch(callbackRequest(), makeEnv());
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Solo Site/);
});

test('GET /oauth/callback returns 502 when the token exchange fails', async () => {
  let sitesCalled = false;
  const worker = createWorker({
    fetchImpl: async (url) => {
      if (url === WEBFLOW_TOKEN_URL) return jsonResponse({ message: 'bad code' }, 400);
      sitesCalled = true;
      return jsonResponse({ sites: [] });
    },
  });
  const response = await worker.fetch(callbackRequest(), makeEnv());
  assert.equal(response.status, 502);
  assert.equal(sitesCalled, false);
  assert.match(await response.text(), /did not approve the connection/i);
});

test('GET /oauth/callback returns 502 when the token request throws', async () => {
  const worker = createWorker({
    fetchImpl: async () => { throw new Error('network down'); },
  });
  const response = await worker.fetch(callbackRequest(), makeEnv());
  assert.equal(response.status, 502);
});

test('GET /oauth/callback still succeeds with a note when the site list fails', async () => {
  const worker = createWorker({
    fetchImpl: async (url) => {
      if (url === WEBFLOW_TOKEN_URL) return jsonResponse({ access_token: 'token' });
      return jsonResponse({ message: 'nope' }, 500);
    },
  });
  const response = await worker.fetch(callbackRequest(), makeEnv());
  assert.equal(response.status, 200);
  assert.match(await response.text(), /could not be loaded/i);
});

test('POST /api/embed-config fails closed when the sync secret is unset', async () => {
  const response = await createWorker().fetch(
    request('/api/embed-config', {
      method: 'POST',
      headers: { authorization: 'Bearer anything', 'content-type': 'application/json' },
      body: JSON.stringify({ form_url: 'https://rewuu.com/f/demo' }),
    }),
    makeEnv({ REWUU_SYNC_SECRET: undefined }),
  );
  assert.equal(response.status, 503);
  const payload = await response.json();
  assert.equal(payload.ok, false);
});

test('POST /api/embed-config rejects missing or wrong credentials', async () => {
  const worker = createWorker();
  const body = JSON.stringify({ form_url: 'https://rewuu.com/f/demo' });
  const missing = await worker.fetch(
    request('/api/embed-config', { method: 'POST', headers: { 'content-type': 'application/json' }, body }),
    makeEnv(),
  );
  assert.equal(missing.status, 401);
  const wrong = await worker.fetch(
    request('/api/embed-config', {
      method: 'POST',
      headers: { authorization: 'Bearer wrong', 'content-type': 'application/json' },
      body,
    }),
    makeEnv(),
  );
  assert.equal(wrong.status, 401);
});

test('POST /api/embed-config accepts Bearer and x-rewuu-sync-secret auth', async () => {
  const worker = createWorker();
  const body = JSON.stringify({ form_url: 'https://rewuu.com/f/demo', label: 'Tell us what you think' });
  for (const headers of [
    { authorization: 'Bearer sync-secret-test', 'content-type': 'application/json' },
    { 'x-rewuu-sync-secret': 'sync-secret-test', 'content-type': 'application/json' },
  ]) {
    const response = await worker.fetch(request('/api/embed-config', { method: 'POST', headers, body }), makeEnv());
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.ok, true);
    assert.equal(payload.form_url, 'https://rewuu.com/f/demo');
    assert.match(payload.snippet, /href="https:\/\/rewuu\.com\/f\/demo"/);
    assert.match(payload.snippet, /rel="noopener noreferrer"/);
    assert.match(payload.snippet, /Tell us what you think/);
    assert.doesNotMatch(payload.snippet, /<script/i);
    assert.doesNotMatch(payload.snippet, /\son[a-z]+\s*=/i);
    assert.doesNotMatch(payload.snippet, /javascript:/i);
  }
});

test('POST /api/embed-config escapes the label and rejects unsafe labels', async () => {
  const worker = createWorker();
  const ok = await worker.fetch(
    request('/api/embed-config', {
      method: 'POST',
      headers: { authorization: 'Bearer sync-secret-test', 'content-type': 'application/json' },
      body: JSON.stringify({ form_url: 'https://rewuu.com/f/demo', label: '<b>Hi</b> & "friends"' }),
    }),
    makeEnv(),
  );
  assert.equal(ok.status, 200);
  const payload = await ok.json();
  assert.match(payload.snippet, /&lt;b&gt;Hi&lt;\/b&gt; &amp; &quot;friends&quot;/);
  assert.doesNotMatch(payload.snippet, /<b>/);

  const tooLong = await worker.fetch(
    request('/api/embed-config', {
      method: 'POST',
      headers: { authorization: 'Bearer sync-secret-test', 'content-type': 'application/json' },
      body: JSON.stringify({ form_url: 'https://rewuu.com/f/demo', label: 'x'.repeat(81) }),
    }),
    makeEnv(),
  );
  assert.equal(tooLong.status, 400);
});

test('POST /api/embed-config rejects invalid JSON and non-object bodies', async () => {
  const worker = createWorker();
  for (const body of ['not-json', '[]', 'null', '"text"']) {
    const response = await worker.fetch(
      request('/api/embed-config', {
        method: 'POST',
        headers: { authorization: 'Bearer sync-secret-test', 'content-type': 'application/json' },
        body,
      }),
      makeEnv(),
    );
    assert.equal(response.status, 400);
  }
});

test('POST /api/embed-config rejects form URLs outside https://rewuu.com/f/', async () => {
  const worker = createWorker();
  const rejected = [
    'javascript:alert(1)',
    'http://rewuu.com/f/demo',
    'https://evil.example/f/demo',
    'https://rewuu.com.evil.example/f/demo',
    'https://evil.example/rewuu.com/f/demo',
    'https://www.rewuu.com/f/demo',
    'https://rewuu.com/other/demo',
    'https://rewuu.com/f/',
    'https://rewuu.com/f/demo/extra',
    'https://user:pass@rewuu.com/f/demo',
    'https://rewuu.com:8443/f/demo',
    'https://rewuu.com/f/../admin',
    'not a url',
    '',
  ];
  for (const formUrl of rejected) {
    const response = await worker.fetch(
      request('/api/embed-config', {
        method: 'POST',
        headers: { authorization: 'Bearer sync-secret-test', 'content-type': 'application/json' },
        body: JSON.stringify({ form_url: formUrl }),
      }),
      makeEnv(),
    );
    assert.equal(response.status, 400, `expected 400 for ${formUrl}`);
  }
});

test('validateFormUrl and buildEmbedSnippet are safe standalone helpers', () => {
  assert.equal(validateFormUrl('https://rewuu.com/f/demo').ok, true);
  assert.equal(validateFormUrl('https://rewuu.com/f/demo?source=site').ok, true);
  assert.equal(validateFormUrl('javascript:alert(1)').ok, false);
  assert.equal(validateFormUrl(null).ok, false);
  const snippet = buildEmbedSnippet('https://rewuu.com/f/demo');
  assert.match(snippet, /^<a /);
  assert.match(snippet, /rel="noopener noreferrer"/);
  assert.doesNotMatch(snippet, /<script/i);
});

test('POST /api/embed-config rejects non-POST methods and unknown API paths return 404', async () => {
  const worker = createWorker();
  const notAllowed = await worker.fetch(request('/api/embed-config'), makeEnv());
  assert.equal(notAllowed.status, 405);
  const missing = await worker.fetch(request('/api/nope'), makeEnv());
  assert.equal(missing.status, 404);
  const pageMissing = await worker.fetch(request('/nope'), makeEnv());
  assert.equal(pageMissing.status, 404);
  assert.match(pageMissing.headers.get('content-type'), /text\/html/);
});

test('README and package copy pass the wording scan', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  assert.deepEqual(scanPublicCopy(readme), []);
});
