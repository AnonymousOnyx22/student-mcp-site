# student-mcp-hub.netlify.app

Static site for the free, open source student MCP servers, plus the optional Pro pages.

- All 14 local MCP servers are free. `/more-mcps/` is the hub.
- Pages: `/`, `/more-mcps/`, `/pro/`, `/pro/thanks/`, `/contact/`, `/contact/sent/`, `/privacy/`, `/terms/`, plus `404.html`.
- `/pro/` offers one-time passes: $4 CAD Semester Pass (4 months) and $9 CAD Full-Year Pass (12 months).
- Without Stripe settings, `/api/checkout` sends buyers back to `/pro/?checkout=unavailable#passes`, which says checkout is unavailable. The `/contact/` form posts to `/api/contact`.
- `netlify/functions/pro.mjs` serves checkout, license checks, pass status and anonymous event counts.

## Tests

```
npm test
```

## Cloudflare Pages

The same repo also deploys to Cloudflare Pages with no build step. `functions/` holds thin
Pages Function wrappers around `netlify/lib/pro.mjs`, and `netlify/functions/*` stays in place
for Netlify. `_headers` sets the security headers on both hosts.

```
npx wrangler login
npx wrangler pages project create student-mcp-hub --production-branch main
npx wrangler pages deploy . --project-name student-mcp-hub --branch main
```

Set the same environment variables (below) as Pages secrets, for example
`npx wrangler pages secret put STRIPE_SECRET_KEY --project-name student-mcp-hub`.
Set `PUBLIC_URL` to the Pages URL or custom domain.

## Contact form

`/contact/` posts to the Pages Function `functions/api/contact.js`,
which validates the email and message. If `CONTACT_WEBHOOK_URL` is set, each submission is sent
there as JSON and the visitor is redirected to `/contact/sent/` or `/pro/thanks/`. If it is not set,
or the webhook fails, the visitor sees a page saying the message was **not** sent, with what they
wrote kept and a prefilled GitHub issue link (plus a mailto link if `CONTACT_EMAIL` is set), so
nothing is silently dropped. JSON clients get `delivered: true` or `delivered: false`.

The Pro package buyers install is hosted at `/pro/brightspace-mcp-pro.tgz`, and `/pro/activate`
shows the install and activation commands after checkout.

## Turning Stripe checkout on

Set these in the Netlify (or Cloudflare Pages) environment variables, then redeploy:

- `STRIPE_SECRET_KEY`: Stripe secret key (test or live).
- `LICENSE_SECRET`: random string, at least 32 characters, used to sign `bmp_` keys. Don't change it after keys are issued.
- `STRIPE_PRICE_SEMESTER` (optional): Stripe one-time Price id for the $4 CAD Semester Pass. It is used only if that Price still charges $4 CAD; otherwise Checkout creates a $4 CAD line item.
- `STRIPE_PRICE_YEAR` (optional): Stripe one-time Price id for the $9 CAD Full-Year Pass. It is used only if that Price still charges $9 CAD; otherwise Checkout creates a $9 CAD line item.
- `PUBLIC_URL` (optional): defaults to `https://student-mcp-hub.netlify.app`.
- `STRIPE_PORTAL_CONFIG` (optional): only used for legacy subscription keys.

Checkout uses `mode: "payment"`. `/api/license` returns `active` only while the payment is paid, not refunded, and `now < expiresAt`.
