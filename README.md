# Rewuu Feedback Forms — Webflow App

A minimal, zero-dependency Cloudflare Worker that implements a Webflow OAuth Data Client for **Rewuu Feedback Forms**.

Rewuu Feedback Forms is **AI customer feedback software** that adds adaptive feedback forms to your Webflow site.

- Company: **Rewuu**
- Product: **Rewuu Feedback Forms**
- Category: **AI customer feedback software**
- Website: https://rewuu.com
- Privacy: https://rewuu.com/privacy
- Terms: https://rewuu.com/terms
- Support: madashti23@gmail.com

## What this app does

- Connects a Webflow site through OAuth with the scopes `sites:read custom_code:write forms:read`.
- Lists the Webflow sites the account authorized.
- Shows a clear setup guide for adding a published Rewuu form link or script-free button through Webflow Custom Code.
- Validates Rewuu form links and returns a responsive, script-free HTML anchor snippet from `POST /api/embed-config`.

The Worker adds no tracking scripts to a customer site and stores no Webflow tokens at rest.

## Routes

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Returns `{"ok":true,"service":"rewuu-webflow-app"}` |
| `GET` | `/` | Landing page with links to Rewuu, Privacy, Terms, and the OAuth start route |
| `GET` | `/oauth/start` | Sets an HttpOnly CSRF `state` cookie and redirects to `https://webflow.com/oauth/authorize` |
| `GET` | `/oauth/callback` | Verifies `state`, exchanges the code at `https://api.webflow.com/oauth/access_token`, lists authorized sites, and shows the setup guide |
| `POST` | `/api/embed-config` | Requires `Authorization: Bearer <REWUU_SYNC_SECRET>` or `x-rewuu-sync-secret`; validates a `https://rewuu.com/f/...` form URL and returns a script-free link/button snippet |

### `POST /api/embed-config`

Request:

```bash
curl -X POST "$WORKER_URL/api/embed-config" \
  -H "Authorization: Bearer $REWUU_SYNC_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"form_url":"https://rewuu.com/f/your-form","label":"Share feedback"}'
```

Response:

```json
{
  "ok": true,
  "form_url": "https://rewuu.com/f/your-form",
  "snippet": "<a class=\"rewuu-feedback-button\" href=\"https://rewuu.com/f/your-form\" target=\"_blank\" rel=\"noopener noreferrer\" style=\"display:inline-block;padding:12px 20px;border-radius:10px;background:#08090a;color:#f7f8f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;font-weight:600;text-decoration:none;\">Share feedback</a>"
}
```

The endpoint fails closed with `503` when `REWUU_SYNC_SECRET` is not set, and returns `401` for missing or wrong credentials. Only `https://rewuu.com/f/...` links are accepted; other hosts, plain HTTP, `javascript:` URLs, and paths outside `/f/` are rejected.

## Environment

| Name | Kind | Notes |
| --- | --- | --- |
| `WEBFLOW_CLIENT_ID` | Secret | Client ID from the Webflow App settings |
| `WEBFLOW_CLIENT_SECRET` | Secret | Client Secret from the Webflow App settings |
| `REWUU_SYNC_SECRET` | Secret | Shared secret for `POST /api/embed-config` |
| `REDIRECT_URI` | Var | `https://rewuu-feedback-forms.madashti23.workers.dev/oauth/callback` |
| `REWUU_SITE_URL` | Var | `https://rewuu.com` |
| `REWUU_PRIVACY_URL` | Var | `https://rewuu.com/privacy` |
| `REWUU_TERMS_URL` | Var | `https://rewuu.com/terms` |

Secrets are set with Wrangler and are never committed:

```bash
npx wrangler secret put WEBFLOW_CLIENT_ID
npx wrangler secret put WEBFLOW_CLIENT_SECRET
npx wrangler secret put REWUU_SYNC_SECRET
```

## Local development

```bash
npm test
npm run scan:wording
npx wrangler dev
```

`npm test` uses the built-in Node test runner and covers the health check, landing page, OAuth start CSRF state, callback success and error paths, embed URL validation, credential fail-closed behavior, and public wording.

## Deploy

```bash
npx wrangler deploy
```

The Worker is deployed on the Cloudflare Workers Free plan with no KV namespaces and no paid features.

## Webflow App settings

- **Install / OAuth start URL:** `https://rewuu-feedback-forms.madashti23.workers.dev/oauth/start`
- **OAuth redirect URI:** `https://rewuu-feedback-forms.madashti23.workers.dev/oauth/callback`
- **Scopes:** `sites:read`, `custom_code:write`, `forms:read`

## License

MIT — see [LICENSE](LICENSE).
