import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import {
  createWorker,
  buildEmbedSnippet,
  validateFormUrl,
  validateSiteId,
  SERVICE_NAME,
  STATE_COOKIE,
  WEBFLOW_AUTHORIZE_URL,
  WEBFLOW_API_BASE_URL,
  WEBFLOW_SCOPES,
  WEBFLOW_SITES_URL,
  WEBFLOW_TOKEN_URL,
  REWUU_SCRIPT_DISPLAY_NAME,
} from '../src/index.js';
import { scanPublicCopy } from '../scripts/wording-scan.mjs';

const WORKER_ORIGIN = 'https://rewuu-feedback-forms.madashti23.workers.dev';
const REDIRECT_URI = `${WORKER_ORIGIN}/oauth/callback`;
const SITE_ID = 'site_1';
const ACCESS_TOKEN = 'wf-token';
const SITE_BASE = `${WEBFLOW_API_BASE_URL}/sites/${SITE_ID}`;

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

function apiRequest(path, { method = 'POST', secret = 'sync-secret-test', body } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (secret) headers.authorization = `Bearer ${secret}`;
  return request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/**
 * Mock for the Webflow Custom Code API endpoints used by the Worker.
 * Tracks applied custom code and registered scripts the same way Webflow does.
 */
function makeCustomCodeMock({ applied = [], registered = [], failOn, missingCustomCodeWhenEmpty = false } = {}) {
  const state = {
    applied: applied.map((script) => ({ ...script })),
    registered: registered.map((script) => ({ ...script })),
  };
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const parsedBody = typeof init.body === 'string' && init.body ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, headers: init.headers || {}, body: parsedBody });
    if (failOn && failOn(method, url)) {
      return jsonResponse({ message: 'upstream failure' }, 500);
    }

    if (url === `${SITE_BASE}/registered_scripts/inline` && method === 'POST') {
      const script = {
        id: 'rewuufeedbackforms',
        displayName: parsedBody.displayName,
        version: parsedBody.version,
        canCopy: false,
        hostedLocation: `https://cdn.webflow.io/${SITE_ID}/rewuufeedbackforms/${parsedBody.version}.js`,
      };
      state.registered = state.registered.filter((item) => item.id !== script.id);
      state.registered.push(script);
      return jsonResponse(script, 201);
    }

    if (url === `${SITE_BASE}/registered_scripts` && method === 'GET') {
      return jsonResponse({ registeredScripts: state.registered, pagination: { limit: 100, offset: 0, total: state.registered.length } });
    }

    if (url === `${SITE_BASE}/custom_code` && method === 'GET') {
      if (missingCustomCodeWhenEmpty && state.applied.length === 0) {
        return jsonResponse({ message: 'Requested resource not found: Custom code block not found', code: 'resource_not_found' }, 404);
      }
      return jsonResponse({ scripts: state.applied });
    }

    if (url === `${SITE_BASE}/custom_code` && method === 'PUT') {
      assert.ok(Array.isArray(parsedBody?.scripts), 'PUT custom_code must send a scripts array');
      state.applied = parsedBody.scripts.map((script) => ({ ...script }));
      return jsonResponse({ scripts: state.applied });
    }

    throw new Error(`Unexpected fetch: ${method} ${url}`);
  };
  return { fetchImpl, state, calls };
}

test('GET /health returns the service health payload', async () => {
  const response = await createWorker().fetch(request('/health'), makeEnv());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, service: 'rewuu-webflow-app' });
  assert.equal(SERVICE_NAME, 'rewuu-webflow-app');
});

test('GET / serves the landing page with required links and programmatic install wording', async () => {
  const response = await createWorker().fetch(request('/'), makeEnv());
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/html/);
  const body = await response.text();
  assert.match(body, /Rewuu Feedback Forms/);
  assert.match(body, /AI customer feedback software/);
  assert.match(body, /Custom Code API/);
  assert.match(body, /href="https:\/\/rewuu\.com"/);
  assert.match(body, /href="https:\/\/rewuu\.com\/privacy"/);
  assert.match(body, /href="https:\/\/rewuu\.com\/terms"/);
  assert.match(body, /href="\/oauth\/start"/);
  assert.match(body, /removed from the site/i);
  assert.doesNotMatch(body, /<script/i);
  assert.doesNotMatch(body, /\bpaste\b/i);
  assert.doesNotMatch(body, /copy-and-paste/i);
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
  assert.match(body, /Custom Code API/);
  assert.match(body, /Uninstall and cleanup/);
  assert.match(body, /removed from the site through the Webflow Custom Code API/);
  assert.match(body, /https:\/\/rewuu\.com\/f\//);
  assert.doesNotMatch(body, /<script/i);
  assert.doesNotMatch(body, /\bpaste\b/i);
  assert.doesNotMatch(body, /copy-and-paste/i);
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
  let called = false;
  const worker = createWorker({ fetchImpl: async () => { called = true; return jsonResponse({}); } });
  const response = await worker.fetch(
    apiRequest('/api/embed-config', {
      body: { site_id: SITE_ID, access_token: ACCESS_TOKEN, form_url: 'https://rewuu.com/f/demo' },
    }),
    makeEnv({ REWUU_SYNC_SECRET: undefined }),
  );
  assert.equal(response.status, 503);
  const payload = await response.json();
  assert.equal(payload.ok, false);
  assert.equal(called, false);
});

test('POST /api/embed-config rejects missing or wrong credentials before calling Webflow', async () => {
  let called = false;
  const worker = createWorker({ fetchImpl: async () => { called = true; return jsonResponse({}); } });
  const body = { site_id: SITE_ID, access_token: ACCESS_TOKEN, form_url: 'https://rewuu.com/f/demo' };
  const missing = await worker.fetch(apiRequest('/api/embed-config', { secret: null, body }), makeEnv());
  assert.equal(missing.status, 401);
  const wrong = await worker.fetch(apiRequest('/api/embed-config', { secret: 'wrong', body }), makeEnv());
  assert.equal(wrong.status, 401);
  assert.equal(called, false);
});

test('POST /api/embed-config requires valid site_id, access_token, form_url and label before applying', async () => {
  let called = false;
  const worker = createWorker({ fetchImpl: async () => { called = true; return jsonResponse({}); } });
  const cases = [
    { access_token: ACCESS_TOKEN, form_url: 'https://rewuu.com/f/demo' },
    { site_id: SITE_ID, form_url: 'https://rewuu.com/f/demo' },
    { site_id: 'site/../../admin', access_token: ACCESS_TOKEN, form_url: 'https://rewuu.com/f/demo' },
    { site_id: SITE_ID, access_token: 'bad token', form_url: 'https://rewuu.com/f/demo' },
    { site_id: SITE_ID, access_token: ACCESS_TOKEN, form_url: 'https://evil.example/f/demo' },
    { site_id: SITE_ID, access_token: ACCESS_TOKEN, form_url: 'javascript:alert(1)' },
    { site_id: SITE_ID, access_token: ACCESS_TOKEN, form_url: 'https://rewuu.com/f/demo', label: 'x'.repeat(81) },
    { site_id: SITE_ID, access_token: ACCESS_TOKEN, form_url: 'https://rewuu.com/f/demo', label: 42 },
    { site_id: SITE_ID, access_token: ACCESS_TOKEN, form_url: 'https://rewuu.com/f/demo', version: 'v1' },
  ];
  for (const body of cases) {
    const response = await worker.fetch(apiRequest('/api/embed-config', { body }), makeEnv());
    assert.equal(response.status, 400, `expected 400 for ${JSON.stringify(body)}`);
  }
  assert.equal(called, false);
});

test('POST /api/embed-config registers and applies the snippet through the Custom Code API', async () => {
  const mock = makeCustomCodeMock({
    applied: [
      { id: 'existing-app-script', location: 'header', version: '2.0.0', attributes: { async: 'true' } },
    ],
  });
  const worker = createWorker({ fetchImpl: mock.fetchImpl });
  const response = await worker.fetch(
    apiRequest('/api/embed-config', {
      body: { site_id: SITE_ID, access_token: ACCESS_TOKEN, form_url: 'https://rewuu.com/f/demo' },
    }),
    makeEnv(),
  );
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.form_url, 'https://rewuu.com/f/demo');
  assert.match(payload.snippet, /href="https:\/\/rewuu\.com\/f\/demo"/);
  assert.match(payload.snippet, /rel="noopener noreferrer"/);
  assert.doesNotMatch(payload.snippet, /<script/i);
  assert.doesNotMatch(payload.snippet, /\son[a-z]+\s*=/i);
  assert.doesNotMatch(payload.snippet, /javascript:/i);
  assert.deepEqual(scanPublicCopy(payload.snippet), []);
  assert.deepEqual(payload.applied, {
    site_id: SITE_ID,
    script_id: 'rewuufeedbackforms',
    version: '1.0.0',
    location: 'footer',
  });

  assert.equal(mock.calls.length, 4);
  const [listCall, registerCall, readCall, applyCall] = mock.calls;
  assert.equal(listCall.method, 'GET');
  assert.equal(listCall.url, `${SITE_BASE}/registered_scripts`);
  assert.equal(registerCall.method, 'POST');
  assert.equal(registerCall.url, `${SITE_BASE}/registered_scripts/inline`);
  assert.equal(registerCall.headers.authorization, `Bearer ${ACCESS_TOKEN}`);
  assert.equal(registerCall.body.displayName, REWUU_SCRIPT_DISPLAY_NAME);
  assert.equal(registerCall.body.version, '1.0.0');
  assert.equal(registerCall.body.sourceCode, payload.snippet);
  assert.equal(registerCall.body.sourceCode.length <= 2000, true);

  assert.equal(readCall.method, 'GET');
  assert.equal(readCall.url, `${SITE_BASE}/custom_code`);
  assert.equal(readCall.headers.authorization, `Bearer ${ACCESS_TOKEN}`);

  assert.equal(applyCall.method, 'PUT');
  assert.equal(applyCall.url, `${SITE_BASE}/custom_code`);
  assert.equal(applyCall.headers.authorization, `Bearer ${ACCESS_TOKEN}`);
  assert.deepEqual(applyCall.body.scripts, [
    { id: 'existing-app-script', location: 'header', version: '2.0.0', attributes: { async: 'true' } },
    { id: 'rewuufeedbackforms', location: 'footer', version: '1.0.0', attributes: {} },
  ]);

  assert.equal(mock.state.applied.length, 2);
  assert.ok(mock.state.applied.some((script) => script.id === 'rewuufeedbackforms' && script.location === 'footer'));
});

test('POST /api/embed-config treats a missing Custom Code block (404) as empty and applies the first script', async () => {
  const mock = makeCustomCodeMock({ missingCustomCodeWhenEmpty: true });
  assert.equal(mock.state.applied.length, 0);
  const worker = createWorker({ fetchImpl: mock.fetchImpl });
  const response = await worker.fetch(
    apiRequest('/api/embed-config', {
      body: { site_id: SITE_ID, access_token: ACCESS_TOKEN, form_url: 'https://rewuu.com/f/demo' },
    }),
    makeEnv(),
  );
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.applied.script_id, 'rewuufeedbackforms');
  assert.deepEqual(mock.state.applied.map((script) => script.id), ['rewuufeedbackforms']);
});

test('POST /api/uninstall treats a missing Custom Code block (404) as nothing to remove', async () => {
  const mock = makeCustomCodeMock({
    missingCustomCodeWhenEmpty: true,
    registered: [{ id: 'rewuufeedbackforms', displayName: REWUU_SCRIPT_DISPLAY_NAME, version: '1.0.0' }],
  });
  const worker = createWorker({ fetchImpl: mock.fetchImpl });
  const response = await worker.fetch(
    apiRequest('/api/uninstall', { body: { site_id: SITE_ID, access_token: ACCESS_TOKEN } }),
    makeEnv(),
  );
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.deepEqual(payload, { ok: true, site_id: SITE_ID, removed: [], removed_count: 0, remaining_scripts: 0 });
});

test('POST /api/embed-config accepts the x-rewuu-sync-secret header, escapes labels, and allows a version', async () => {
  const mock = makeCustomCodeMock();
  const worker = createWorker({ fetchImpl: mock.fetchImpl });
  const response = await worker.fetch(
    request('/api/embed-config', {
      method: 'POST',
      headers: { 'x-rewuu-sync-secret': 'sync-secret-test', 'content-type': 'application/json' },
      body: JSON.stringify({
        site_id: SITE_ID,
        access_token: ACCESS_TOKEN,
        form_url: 'https://rewuu.com/f/demo',
        label: '<b>Hi</b> & "friends"',
        version: '1.2.3',
      }),
    }),
    makeEnv(),
  );
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.ok(payload.snippet.includes('a.textContent="\\u003cb\\u003eHi\\u003c/b\\u003e \\u0026 \\"friends\\""'));
  assert.doesNotMatch(payload.snippet, /<b>/);
  assert.equal(payload.applied.version, '1.2.3');
  assert.equal(mock.state.applied[0].version, '1.2.3');
});

test('POST /api/embed-config bumps the script version when the requested version is already registered', async () => {
  const mock = makeCustomCodeMock({
    registered: [
      { id: 'rewuufeedbackforms', displayName: REWUU_SCRIPT_DISPLAY_NAME, version: '1.0.0' },
    ],
  });
  const worker = createWorker({ fetchImpl: mock.fetchImpl });
  const response = await worker.fetch(
    apiRequest('/api/embed-config', {
      body: { site_id: SITE_ID, access_token: ACCESS_TOKEN, form_url: 'https://rewuu.com/f/demo' },
    }),
    makeEnv(),
  );
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.applied.version, '1.0.1');
  const registerCall = mock.calls.find((call) => call.method === 'POST' && call.url.endsWith('/registered_scripts/inline'));
  assert.equal(registerCall.body.version, '1.0.1');
});

test('POST /api/embed-config replaces a previously applied Rewuu script instead of duplicating it', async () => {
  const mock = makeCustomCodeMock({
    applied: [{ id: 'rewuufeedbackforms', location: 'footer', version: '1.0.0', attributes: {} }],
  });
  const worker = createWorker({ fetchImpl: mock.fetchImpl });
  const response = await worker.fetch(
    apiRequest('/api/embed-config', {
      body: { site_id: SITE_ID, access_token: ACCESS_TOKEN, form_url: 'https://rewuu.com/f/updated' },
    }),
    makeEnv(),
  );
  assert.equal(response.status, 200);
  assert.equal(mock.state.applied.length, 1);
  assert.equal(mock.state.applied[0].id, 'rewuufeedbackforms');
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
      apiRequest('/api/embed-config', {
        body: { site_id: SITE_ID, access_token: ACCESS_TOKEN, form_url: formUrl },
      }),
      makeEnv(),
    );
    assert.equal(response.status, 400, `expected 400 for ${formUrl}`);
  }
});

test('POST /api/embed-config returns 502 when any Custom Code API step fails', async () => {
  const cases = [
    {
      failOn: (method, url) => method === 'POST' && url.endsWith('/registered_scripts/inline'),
      code: 'custom_code_register_failed',
    },
    {
      failOn: (method, url) => method === 'GET' && url.endsWith('/custom_code'),
      code: 'custom_code_read_failed',
    },
    {
      failOn: (method, url) => method === 'PUT' && url.endsWith('/custom_code'),
      code: 'custom_code_apply_failed',
    },
  ];
  for (const { failOn, code } of cases) {
    const mock = makeCustomCodeMock({ failOn });
    const worker = createWorker({ fetchImpl: mock.fetchImpl });
    const response = await worker.fetch(
      apiRequest('/api/embed-config', {
        body: { site_id: SITE_ID, access_token: ACCESS_TOKEN, form_url: 'https://rewuu.com/f/demo' },
      }),
      makeEnv(),
    );
    assert.equal(response.status, 502);
    const payload = await response.json();
    assert.equal(payload.ok, false);
    assert.equal(payload.error, code);
  }
});

test('POST /api/embed-config returns 502 when the network request throws', async () => {
  const worker = createWorker({
    fetchImpl: async () => { throw new Error('network down'); },
  });
  const response = await worker.fetch(
    apiRequest('/api/embed-config', {
      body: { site_id: SITE_ID, access_token: ACCESS_TOKEN, form_url: 'https://rewuu.com/f/demo' },
    }),
    makeEnv(),
  );
  assert.equal(response.status, 502);
  const payload = await response.json();
  assert.equal(payload.error, 'custom_code_network_failed');
});

test('POST /api/uninstall removes the applied Rewuu snippet and keeps other scripts', async () => {
  const mock = makeCustomCodeMock({
    applied: [
      { id: 'rewuufeedbackforms', location: 'footer', version: '1.0.0', attributes: {} },
      { id: 'existing-app-script', location: 'header', version: '2.0.0', attributes: { defer: 'true' } },
    ],
    registered: [
      { id: 'rewuufeedbackforms', displayName: REWUU_SCRIPT_DISPLAY_NAME, version: '1.0.0' },
      { id: 'existing-app-script', displayName: 'Existing App Script', version: '2.0.0' },
    ],
  });
  const worker = createWorker({ fetchImpl: mock.fetchImpl });
  const response = await worker.fetch(
    apiRequest('/api/uninstall', {
      body: { site_id: SITE_ID, access_token: ACCESS_TOKEN },
    }),
    makeEnv(),
  );
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.site_id, SITE_ID);
  assert.deepEqual(payload.removed, ['rewuufeedbackforms']);
  assert.equal(payload.removed_count, 1);
  assert.equal(payload.remaining_scripts, 1);

  assert.equal(mock.calls.length, 3);
  assert.equal(mock.calls[0].method, 'GET');
  assert.equal(mock.calls[0].url, `${SITE_BASE}/registered_scripts`);
  assert.equal(mock.calls[1].method, 'GET');
  assert.equal(mock.calls[1].url, `${SITE_BASE}/custom_code`);
  assert.equal(mock.calls[2].method, 'PUT');
  assert.equal(mock.calls[2].url, `${SITE_BASE}/custom_code`);
  assert.deepEqual(mock.calls[2].body.scripts, [
    { id: 'existing-app-script', location: 'header', version: '2.0.0', attributes: { defer: 'true' } },
  ]);
  assert.deepEqual(mock.state.applied.map((script) => script.id), ['existing-app-script']);
});

test('DELETE /api/embed-config removes the applied Rewuu snippet too', async () => {
  const mock = makeCustomCodeMock({
    applied: [{ id: 'rewuufeedbackforms', location: 'footer', version: '1.0.0', attributes: {} }],
    registered: [{ id: 'rewuufeedbackforms', displayName: REWUU_SCRIPT_DISPLAY_NAME, version: '1.0.0' }],
  });
  const worker = createWorker({ fetchImpl: mock.fetchImpl });
  const response = await worker.fetch(
    apiRequest('/api/embed-config', {
      method: 'DELETE',
      body: { site_id: SITE_ID, access_token: ACCESS_TOKEN },
    }),
    makeEnv(),
  );
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.ok, true);
  assert.deepEqual(payload.removed, ['rewuufeedbackforms']);
  assert.equal(payload.removed_count, 1);
  assert.equal(payload.remaining_scripts, 0);
  assert.deepEqual(mock.state.applied, []);
});

test('POST /api/uninstall is idempotent when no Rewuu snippet is applied', async () => {
  const mock = makeCustomCodeMock({
    applied: [{ id: 'existing-app-script', location: 'header', version: '2.0.0', attributes: {} }],
    registered: [{ id: 'rewuufeedbackforms', displayName: REWUU_SCRIPT_DISPLAY_NAME, version: '1.0.0' }],
  });
  const worker = createWorker({ fetchImpl: mock.fetchImpl });
  const response = await worker.fetch(
    apiRequest('/api/uninstall', { body: { site_id: SITE_ID, access_token: ACCESS_TOKEN } }),
    makeEnv(),
  );
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.ok, true);
  assert.deepEqual(payload.removed, []);
  assert.equal(payload.removed_count, 0);
  assert.equal(payload.remaining_scripts, 1);
  assert.equal(mock.calls.length, 2);
  assert.deepEqual(mock.state.applied.map((script) => script.id), ['existing-app-script']);
});

test('POST /api/uninstall and DELETE /api/embed-config fail closed on auth', async () => {
  let called = false;
  const worker = createWorker({ fetchImpl: async () => { called = true; return jsonResponse({}); } });
  const body = { site_id: SITE_ID, access_token: ACCESS_TOKEN };
  for (const [path, method] of [['/api/uninstall', 'POST'], ['/api/embed-config', 'DELETE']]) {
    const noSecret = await worker.fetch(
      apiRequest(path, { method, body }),
      makeEnv({ REWUU_SYNC_SECRET: undefined }),
    );
    assert.equal(noSecret.status, 503);
    const wrongSecret = await worker.fetch(apiRequest(path, { method, secret: 'wrong', body }), makeEnv());
    assert.equal(wrongSecret.status, 401);
  }
  assert.equal(called, false);
});

test('POST /api/uninstall validates site_id, access_token and JSON', async () => {
  let called = false;
  const worker = createWorker({ fetchImpl: async () => { called = true; return jsonResponse({}); } });
  const cases = [
    { access_token: ACCESS_TOKEN },
    { site_id: SITE_ID },
    { site_id: 'bad site', access_token: ACCESS_TOKEN },
    { site_id: SITE_ID, access_token: '' },
  ];
  for (const body of cases) {
    const response = await worker.fetch(apiRequest('/api/uninstall', { body }), makeEnv());
    assert.equal(response.status, 400, `expected 400 for ${JSON.stringify(body)}`);
  }
  const badJson = await worker.fetch(
    request('/api/uninstall', {
      method: 'POST',
      headers: { authorization: 'Bearer sync-secret-test', 'content-type': 'application/json' },
      body: 'not-json',
    }),
    makeEnv(),
  );
  assert.equal(badJson.status, 400);
  assert.equal(called, false);
});

test('POST /api/uninstall returns 502 when the Custom Code API fails', async () => {
  const cases = [
    {
      failOn: (method, url) => method === 'GET' && url.endsWith('/registered_scripts'),
      code: 'custom_code_registered_scripts_failed',
    },
    {
      failOn: (method, url) => method === 'PUT' && url.endsWith('/custom_code'),
      code: 'custom_code_remove_failed',
    },
  ];
  for (const { failOn, code } of cases) {
    const mock = makeCustomCodeMock({
      applied: [{ id: 'rewuufeedbackforms', location: 'footer', version: '1.0.0', attributes: {} }],
      registered: [{ id: 'rewuufeedbackforms', displayName: REWUU_SCRIPT_DISPLAY_NAME, version: '1.0.0' }],
      failOn,
    });
    const worker = createWorker({ fetchImpl: mock.fetchImpl });
    const response = await worker.fetch(
      apiRequest('/api/uninstall', { body: { site_id: SITE_ID, access_token: ACCESS_TOKEN } }),
      makeEnv(),
    );
    assert.equal(response.status, 502);
    const payload = await response.json();
    assert.equal(payload.ok, false);
    assert.equal(payload.error, code);
  }
});

test('validateFormUrl, validateSiteId and buildEmbedSnippet are safe standalone helpers', () => {
  assert.equal(validateFormUrl('https://rewuu.com/f/demo').ok, true);
  assert.equal(validateFormUrl('https://rewuu.com/f/demo?source=site').ok, true);
  assert.equal(validateFormUrl('javascript:alert(1)').ok, false);
  assert.equal(validateFormUrl(null).ok, false);

  assert.equal(validateSiteId('site_1').ok, true);
  assert.equal(validateSiteId('580e63e98c9a982ac9b8b741').ok, true);
  assert.equal(validateSiteId('').ok, false);
  assert.equal(validateSiteId(null).ok, false);
  assert.equal(validateSiteId('site/../../admin').ok, false);

  const snippet = buildEmbedSnippet('https://rewuu.com/f/demo');
  assert.match(snippet, /^\(function\(\)\{/);
  assert.match(snippet, /rewuu-feedback-button/);
  assert.match(snippet, /rel="noopener noreferrer"/);
  assert.doesNotMatch(snippet, /<script/i);
  assert.doesNotThrow(() => new Function(snippet));
});

test('buildEmbedSnippet executes and appends one safe feedback link to the page', () => {
  const appended = [];
  const fakeDocument = {
    body: { appendChild: (el) => appended.push(el) },
    createElement: (tag) => ({ tagName: tag, style: {} }),
    addEventListener: () => {},
  };
  vm.runInNewContext(buildEmbedSnippet('https://rewuu.com/f/demo', 'Share feedback'), { document: fakeDocument });
  assert.equal(appended.length, 1);
  const link = appended[0];
  assert.equal(link.tagName, 'a');
  assert.equal(link.className, 'rewuu-feedback-button');
  assert.equal(link.href, 'https://rewuu.com/f/demo');
  assert.equal(link.target, '_blank');
  assert.equal(link.rel, 'noopener noreferrer');
  assert.equal(link.textContent, 'Share feedback');
});

test('API routes reject unsupported methods and unknown paths return 404', async () => {
  const worker = createWorker();
  for (const [path, method] of [
    ['/api/embed-config', 'GET'],
    ['/api/embed-config', 'PUT'],
    ['/api/uninstall', 'GET'],
    ['/api/uninstall', 'DELETE'],
  ]) {
    const response = await worker.fetch(request(path, { method }), makeEnv());
    assert.equal(response.status, 405, `expected 405 for ${method} ${path}`);
  }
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
