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

- Connects a Webflow site through OAuth with the scopes `sites:read custom_code:read custom_code:write forms:read`.
- Lists the Webflow sites the account authorized.
- Registers a small Rewuu Feedback Forms feedback-link snippet with Webflow's **Custom Code API** (`POST /v2/sites/{site_id}/registered_scripts/inline`) and applies it to the chosen site (`PUT /v2/sites/{site_id}/custom_code`), so installation is fully programmatic and needs no manual theme-code edits. A site with no Custom Code block yet returns 404 from `GET /v2/sites/{site_id}/custom_code`; the app treats that as an empty script list and creates the block with the first `PUT`.
- When a script version is already registered for the site, the app increments the patch version so a reinstall still succeeds.
- Removes the applied Rewuu snippet through the Custom Code API on uninstall or disconnect: the app reads the registered scripts, finds its own Rewuu script, and updates the site's Custom Code to drop it while keeping any other applied scripts.
- Validates Rewuu form links and builds a small JavaScript snippet that inserts one accessible feedback link into the published page (no tracking and no third-party libraries).

The Worker adds no tracking to a customer site and stores no Webflow access tokens at rest.

## Routes

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Returns `{"ok":true,"service":"rewuu-webflow-app"}` |
| `GET` | `/` | Landing page with links to Rewuu, Privacy, Terms, and the OAuth start route |
| `GET` | `/oauth/start` | Sets an HttpOnly CSRF `state` cookie and redirects to `https://webflow.com/oauth/authorize` |
| `GET` | `/oauth/callback` | Verifies `state`, exchanges the code at `https://api.webflow.com/oauth/access_token`, lists authorized sites, and explains programmatic install and uninstall cleanup |
| `POST` | `/api/embed-config` | Requires `Authorization: Bearer <REWUU_SYNC_SECRET>` or `x-rewuu-sync-secret`; validates the site, token, and `https://rewuu.com/f/...` form URL, then registers and applies the feedback link snippet through the Custom Code API |
| `DELETE` | `/api/embed-config` | Same authentication and body as `POST /api/uninstall`; removes the applied Rewuu snippet through the Custom Code API |
| `POST` | `/api/uninstall` | Requires the sync secret; removes the applied Rewuu snippet from the site through the Custom Code API on uninstall or disconnect |

### `POST /api/embed-config`

Request:

```bash
curl -X POST "$WORKER_URL/api/embed-config" \
  -H "Authorization: Bearer $REWUU_SYNC_SECRET" \
  -H "Content-Type: application/json" \
  -d '{
    "site_id": "580e63e98c9a982ac9b8b741",
    "access_token": "$WEBFLOW_ACCESS_TOKEN",
    "form_url": "https://rewuu.com/f/your-form",
    "label": "Share feedback"
  }'
```

Response:

```json
{
  "ok": true,
  "form_url": "https://rewuu.com/f/your-form",
  "snippet": "(function(){function m(){var a=document.createElement(\"a\");a.className=\"rewuu-feedback-button\";a.href=\"https://rewuu.com/f/your-form\";a.target=\"_blank\";a.rel=\"noopener noreferrer\";a.textContent=\"Share feedback\";a.style.cssText=\"display:inline-block;padding:12px 20px;border-radius:10px;background:#08090a;color:#f7f8f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;font-weight:600;text-decoration:none;\";if(document.body){document.body.appendChild(a);}}if(document.body){m();}else{document.addEventListener(\"DOMContentLoaded\",m);}})();",
  "applied": {
    "site_id": "580e63e98c9a982ac9b8b741",
    "script_id": "rewuufeedbackforms",
    "version": "1.0.0",
    "location": "footer"
  }
}
```

The endpoint fails closed with `503` when `REWUU_SYNC_SECRET` is not set and returns `401` for missing or wrong credentials. `site_id`, `access_token`, and `form_url` are required; only `https://rewuu.com/f/...` links are accepted, and other hosts, plain HTTP, `javascript:` URLs, and paths outside `/f/` are rejected before any Webflow request is made. Webflow calls use the supplied bearer token for that request only and the token is never stored. An optional `version` SemVer string defaults to `1.0.0`.

### `POST /api/uninstall` and `DELETE /api/embed-config`

Request:

```bash
curl -X POST "$WORKER_URL/api/uninstall" \
  -H "Authorization: Bearer $REWUU_SYNC_SECRET" \
  -H "Content-Type: application/json" \
  -d '{
    "site_id": "580e63e98c9a982ac9b8b741",
    "access_token": "$WEBFLOW_ACCESS_TOKEN"
  }'
```

Response:

```json
{
  "ok": true,
  "site_id": "580e63e98c9a982ac9b8b741",
  "removed": ["rewuufeedbackforms"],
  "removed_count": 1,
  "remaining_scripts": 0
}
```

Uninstall cleanup calls `GET /v2/sites/{site_id}/registered_scripts` to identify the Rewuu script, reads `GET /v2/sites/{site_id}/custom_code`, and writes the remaining scripts with `PUT /v2/sites/{site_id}/custom_code`, which removes the Rewuu snippet from the site while preserving other applied scripts. The endpoint is idempotent: when no Rewuu snippet is applied it returns `200` with `removed: []` and makes no write. On disconnect or app uninstall, the applied Rewuu button/link is removed from the site through the Custom Code API; no snippet stays behind in the published site.

## Environment

| Name | Kind | Notes |
| --- | --- | --- |
| `WEBFLOW_CLIENT_ID` | Secret | Client ID from the Webflow App settings |
| `WEBFLOW_CLIENT_SECRET` | Secret | Client Secret from the Webflow App settings |
| `REWUU_SYNC_SECRET` | Secret | Shared secret for `POST /api/embed-config`, `DELETE /api/embed-config`, and `POST /api/uninstall` |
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

`npm test` uses the built-in Node test runner and covers the health check, landing page, OAuth start CSRF state, callback success and error paths, programmatic Custom Code API install, uninstall removal, credential fail-closed behavior, input validation, and public wording.

## Deploy

```bash
npx wrangler deploy
```

The Worker is deployed on the Cloudflare Workers Free plan with no KV namespaces and no paid features.

## Webflow App settings

- **Install / OAuth start URL:** `https://rewuu-feedback-forms.madashti23.workers.dev/oauth/start`
- **OAuth redirect URI:** `https://rewuu-feedback-forms.madashti23.workers.dev/oauth/callback`
- **Scopes:** `sites:read`, `custom_code:read`, `custom_code:write`, `forms:read`

## License

MIT — see [LICENSE](LICENSE).
