# student-mcp-hub.netlify.app

Static site for the free, open source student MCP servers, plus the optional Pro pages.

- All 14 local MCP servers are free. `/more-mcps/` is the hub.
- Pages: `/`, `/more-mcps/`, `/pro/`, `/pro/thanks/`, `/contact/`, `/contact/sent/`, `/privacy/`, `/terms/`, plus `404.html`.
- `/pro/` offers one-time passes: $4 CAD Semester Pass (4 months) and $9 CAD Full-Year Pass (12 months).
- Without Stripe settings, `/pro/` runs as an early-access waitlist (Netlify Forms, form name `pro-waitlist`).
- `netlify/functions/pro.mjs` serves checkout, license checks, pass status and anonymous event counts.

## Tests

```
npm test
```

## Turning Stripe checkout on

Set these in Netlify environment variables, then redeploy:

- `STRIPE_SECRET_KEY`: Stripe secret key (test or live).
- `LICENSE_SECRET`: random string, at least 32 characters, used to sign `bmp_` keys. Don't change it after keys are issued.
- `STRIPE_PRICE_SEMESTER` (optional): Stripe one-time Price id for the $4 CAD Semester Pass. It is used only if that Price still charges $4 CAD; otherwise Checkout creates a $4 CAD line item.
- `STRIPE_PRICE_YEAR` (optional): Stripe one-time Price id for the $9 CAD Full-Year Pass. It is used only if that Price still charges $9 CAD; otherwise Checkout creates a $9 CAD line item.
- `PUBLIC_URL` (optional): defaults to `https://student-mcp-hub.netlify.app`.
- `STRIPE_PORTAL_CONFIG` (optional): only used for legacy subscription keys.

Checkout uses `mode: "payment"`. `/api/license` returns `active` only while the payment is paid, not refunded, and `now < expiresAt`.
