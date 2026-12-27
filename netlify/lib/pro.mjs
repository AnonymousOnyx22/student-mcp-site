// Pro checkout and licensing for one-time passes.
// Adapted from the paid-launch branch, which sold a $4 CAD/month subscription.
//
// Stripe stays the only record: a license key is a Stripe Checkout Session id
// plus an HMAC, so nothing about students is stored on this site. A pass is
// active while the payment is paid, not refunded, and now < expiresAt
// (4 months for the Semester Pass, 12 months for the Full-Year Pass).
//
// Without STRIPE_SECRET_KEY, /api/checkout sends buyers back to /pro/?checkout=unavailable#passes,
// where the page says checkout is unavailable.
import { createHmac, timingSafeEqual } from "node:crypto";

// Cloudflare Pages passes its bindings and secrets as context.env on every
// request. The Pages Function wrappers call useEnv(context.env) first, so the
// same helper works on Netlify (Netlify.env / process.env) and Cloudflare.
let boundEnv;

export function useEnv(bindings) {
  boundEnv = bindings && typeof bindings === "object" ? bindings : undefined;
}

export function env(name, fallback = "") {
  const bound = boundEnv?.[name];
  const value = (typeof bound === "string" ? bound : undefined)
    ?? globalThis.Netlify?.env?.get?.(name)
    ?? globalThis.process?.env?.[name]
    ?? fallback;
  return String(value).trim();
}

export const PRO_PACKAGE = "brightspace-mcp-pro.tgz";

const publicUrl = () => env("PUBLIC_URL", "https://student-mcp-hub.netlify.app").replace(/\/$/, "");

export const PLANS = {
  semester: { id: "semester", name: "Semester Pass", months: 4, amount: 400, currency: "cad", priceEnv: "STRIPE_PRICE_SEMESTER" },
  year: { id: "year", name: "Full-Year Pass", months: 12, amount: 900, currency: "cad", priceEnv: "STRIPE_PRICE_YEAR" },
};

/** Checkout is live only when both the Stripe key and a strong license secret exist. */
export function checkoutEnabled() {
  return Boolean(env("STRIPE_SECRET_KEY")) && env("LICENSE_SECRET").length >= 32;
}

// ---------- license keys ----------
// New pass keys:   bmp_p<hex(checkout session id)>_<sig>
// Legacy keys from the subscription launch (bmp_<subscription suffix>_<sig>)
// still validate, so nobody who paid before loses access.

function hmac(payload) {
  const secret = env("LICENSE_SECRET");
  if (secret.length < 32) throw new Error("LICENSE_SECRET is not set.");
  return createHmac("sha256", secret).update(payload).digest("base64url").slice(0, 24);
}

function sameSig(expected, given) {
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function licenseKeyForSession(sessionId) {
  if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId)) throw new Error("Unexpected checkout session id.");
  const body = "p" + Buffer.from(sessionId, "utf8").toString("hex");
  return `bmp_${body}_${hmac(`pass:${sessionId}`)}`;
}

/** Legacy subscription key, kept so older keys can still be checked. */
export function licenseKeyFor(subscriptionId) {
  if (!/^sub_[A-Za-z0-9]+$/.test(subscriptionId)) throw new Error("Unexpected subscription id.");
  return `bmp_${subscriptionId.slice(4)}_${hmac(subscriptionId)}`;
}

/**
 * What a key refers to, or null if it is malformed or forged.
 * { kind: "pass", sessionId } or { kind: "subscription", subscriptionId }.
 */
export function parseKey(key) {
  const match = /^bmp_([A-Za-z0-9]+)_([A-Za-z0-9_-]{16,})$/.exec(String(key ?? "").trim());
  if (!match) return null;
  const [, body, sig] = match;
  if (/^p(?:[0-9a-f]{2})+$/.test(body)) {
    const sessionId = Buffer.from(body.slice(1), "hex").toString("utf8");
    if (/^cs_[A-Za-z0-9_]+$/.test(sessionId) && sameSig(hmac(`pass:${sessionId}`), sig)) {
      return { kind: "pass", sessionId };
    }
  }
  const subscriptionId = `sub_${body}`;
  if (sameSig(hmac(subscriptionId), sig)) return { kind: "subscription", subscriptionId };
  return null;
}

/** Back-compat helper used by the old tests: subscription id or null. */
export function subscriptionFromKey(key) {
  const parsed = parseKey(key);
  return parsed?.kind === "subscription" ? parsed.subscriptionId : null;
}

// ---------- dates ----------

/** Add whole calendar months in UTC, clamping to the end of the target month. */
export function addMonths(unixSeconds, months) {
  const d = new Date(unixSeconds * 1000);
  const day = d.getUTCDate();
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return Math.floor(target.getTime() / 1000);
}

export function planFromSession(session) {
  const meta = session?.metadata?.plan;
  if (meta && PLANS[meta]) return PLANS[meta];
  // Older passes sold before the price drop have no plan metadata only in rare cases.
  // 1900 was the old Full-Year price; 900 was the old Semester price (now the Full-Year price),
  // so without metadata an amount of 900 is treated as the older Semester Pass.
  if (session?.amount_total === 1900) return PLANS.year;
  return PLANS.semester;
}

// ---------- Stripe ----------

function form(value, prefix = "", out = new URLSearchParams()) {
  if (value === undefined || value === null) return out;
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value)) form(v, prefix ? `${prefix}[${k}]` : k, out);
  } else {
    out.append(prefix, String(value));
  }
  return out;
}

// branding_settings on Checkout Sessions needs API version 2025-09-30.clover or later.
// It is sent only when creating a Checkout Session, so every other Stripe call keeps
// using the account's default API version.
export const CHECKOUT_STRIPE_VERSION = "2025-09-30.clover";

export const CHECKOUT_BRANDING = {
  display_name: "Payment Holdings",
  background_color: "#f8f7f4",
  button_color: "#1d4ed8",
};

export async function stripeCall(method, path, params, { stripeVersion } = {}) {
  const key = env("STRIPE_SECRET_KEY");
  if (!key) throw new Error("Payments aren't set up yet.");
  const headers = { authorization: `Bearer ${key}`, "content-type": "application/x-www-form-urlencoded" };
  if (stripeVersion) headers["stripe-version"] = stripeVersion;
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    method,
    headers,
    body: params ? form(params) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(json.error?.message || `Stripe error ${res.status}`);
    error.status = res.status;
    throw error;
  }
  return json;
}

const idOf = (v) => (typeof v === "string" ? v : v?.id) ?? null;
const periodEnd = (sub) => sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end ?? null;

// ---------- responses ----------

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...HEADERS } });

const redirect = (url, status = 303) => new Response(null, { status, headers: { location: url, ...HEADERS } });

const ICON = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%23111315'/%3E%3Ctext x='32' y='46' font-family='Georgia,serif' font-size='42' fill='%23f8f7f4' text-anchor='middle'%3ES%3C/text%3E%3Ccircle cx='50' cy='50' r='5' fill='%2360a5fa'/%3E%3C/svg%3E";

// Same paper-and-ink shell, sticky navbar and footer as the static pages.
function page(title, body, status = 200) {
  return new Response(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="theme-color" content="#f8f7f4">
<title>${esc(title)} | Student MCP</title>
<link rel="icon" href="${ICON}">
<link rel="stylesheet" href="/hub.css">
<script>document.documentElement.classList.add("js")</script>
</head>
<body class="hub">
<div class="pass-bar">
  <div class="wrap pass-bar-in">
    <p><span class="pass-bar-tag">Pro</span> <strong>$4 CAD Semester Pass</strong> (4 months) or <strong>$9 CAD Full-Year Pass</strong> (12 months). One-time payment, no subscription.</p>
    <a href="/pro/#passes" data-track="pro_click" data-track-label="top_bar">See the passes</a>
  </div>
</div>
<header class="nav">
  <div class="wrap nav-in">
    <a class="brand" href="/"><span class="logo" aria-hidden="true"><i></i><i></i><i></i><i></i></span>Student MCP</a>
    <nav aria-label="Main"><a href="/#setup">Set up</a><a href="/more-mcps/">All 14 tools</a><a href="/pro/" aria-current="page">Pro</a><a class="cta pass-cta" href="/pro/#passes" data-track="pro_click" data-track-label="nav_pass">$4 CAD Semester Pass</a><a class="cta" href="/#setup">Get started free</a></nav>
  </div>
</header>
<main>
<div class="wrap">
  <p class="crumbs"><a href="/">Home</a> / <a href="/pro/">Pro</a></p>
  <div class="page-hero">
${body}
  </div>
</div>
</main>
<footer>
  <div class="wrap">
    <p class="foot-pass">Optional Pro is a one-time pass: <a href="/pro/#passes">$4 CAD Semester Pass</a> (4 months) or <a href="/pro/#passes">$9 CAD Full-Year Pass</a> (12 months). No subscription, no auto-renewal. The 14 tools stay free.</p>
    <p><strong>Student MCP</strong>, built by AnonymousOnyx22, a student developer. Not affiliated with D2L, Instructure, Moodle or Google.
    · <a href="/">Home</a> · <a href="/more-mcps/">All 14 tools</a> · <a href="/pro/">Pro</a> · <a href="/contact/">Contact</a> · <a href="/privacy/">Privacy</a> · <a href="/terms/">Terms</a> · <a href="https://github.com/AnonymousOnyx22/student-mcp-site">GitHub</a></p>
  </div>
</footer>
<script src="/site.js" defer></script>
<script src="/hub-motion.js" defer></script>
<script src="/analytics.js" defer></script>
</body>
</html>`, { status, headers: { "content-type": "text/html; charset=utf-8", ...HEADERS } });
}

const problem = (title, message, status = 400) =>
  page(title, `<span class="kicker">Pro</span><h1>${esc(title)}</h1><p class="lede">${message}</p><div class="cta-row"><a class="btn" href="/pro/">Back to Pro</a></div>`, status);

async function readBody(req) {
  const type = req.headers.get("content-type") || "";
  if (type.includes("application/json")) return req.json().catch(() => ({}));
  return Object.fromEntries(new URLSearchParams(await req.text()));
}

const fmtDate = (unix) => new Date(unix * 1000).toLocaleDateString("en-CA", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });

// ---------- pass status ----------

async function refundedOrDisputed(session) {
  const pi = idOf(session.payment_intent);
  if (!pi) return false;
  try {
    const intent = await stripeCall("GET", `payment_intents/${encodeURIComponent(pi)}?expand[]=latest_charge`);
    const charge = intent.latest_charge;
    if (charge && typeof charge === "object" && (charge.refunded || charge.disputed)) return true;
    return false;
  } catch {
    return false;
  }
}

/** Status of a one-time pass bought through Checkout. */
export async function passStatus(sessionId, now = Math.floor(Date.now() / 1000)) {
  const session = await stripeCall("GET", `checkout/sessions/${encodeURIComponent(sessionId)}`);
  const plan = planFromSession(session);
  const start = session.created ?? now;
  const expiresAt = addMonths(start, plan.months);
  const base = { plan: plan.id, planName: plan.name, expiresAt, expiresAtIso: new Date(expiresAt * 1000).toISOString(), periodEnd: expiresAt };
  if (session.status !== "complete" || session.payment_status !== "paid") return { ...base, active: false, status: "unpaid" };
  if (await refundedOrDisputed(session)) return { ...base, active: false, status: "refunded" };
  if (now >= expiresAt) return { ...base, active: false, status: "expired" };
  return { ...base, active: true, status: "active" };
}

// ---------- routes ----------

export async function proStatus() {
  return json({
    checkoutEnabled: checkoutEnabled(),
    mode: checkoutEnabled() ? "checkout" : "waitlist",
    plans: Object.values(PLANS).map((p) => ({ id: p.id, name: p.name, months: p.months, amount: p.amount, currency: p.currency.toUpperCase() })),
  });
}

/**
 * Use a configured Stripe Price id only if it still charges the current plan price.
 * A Price left over from an earlier price is ignored, so checkout always charges
 * the amount shown on the site.
 */
async function configuredPriceMatches(plan) {
  const priceId = env(plan.priceEnv);
  if (!priceId) return false;
  try {
    const price = await stripeCall("GET", `prices/${encodeURIComponent(priceId)}`);
    const matches = price.unit_amount === plan.amount && price.currency === plan.currency && !price.recurring && price.active !== false;
    if (!matches) console.log(JSON.stringify({ checkout: "configured price ignored", plan: plan.id, priceId, unit_amount: price.unit_amount, currency: price.currency }));
    return matches;
  } catch (error) {
    console.log(JSON.stringify({ checkout: "configured price lookup failed", plan: plan.id, priceId, error: error.message }));
    return false;
  }
}

export async function checkout(req) {
  const body = await readBody(req);
  const plan = PLANS[String(body.plan ?? "semester")] ?? PLANS.semester;
  if (!checkoutEnabled()) return redirect(`${publicUrl()}/pro/?checkout=unavailable&plan=${plan.id}#passes`);
  const lineItem = (await configuredPriceMatches(plan))
    ? { price: env(plan.priceEnv), quantity: 1 }
    : {
        quantity: 1,
        price_data: {
          currency: plan.currency,
          unit_amount: plan.amount,
          product_data: { name: `Student MCP Pro: ${plan.name} (${plan.months} months)` },
        },
      };
  try {
    const session = await stripeCall("POST", "checkout/sessions", {
      mode: "payment",
      line_items: [lineItem],
      metadata: { plan: plan.id, months: plan.months },
      payment_intent_data: { metadata: { plan: plan.id, months: plan.months } },
      success_url: `${publicUrl()}/pro/activate?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${publicUrl()}/pro/`,
      allow_promotion_codes: true,
      // Show "Payment Holdings" and the site's paper-and-ink colors instead of the
      // account-wide Stripe branding, without changing the account settings.
      branding_settings: CHECKOUT_BRANDING,
    }, { stripeVersion: CHECKOUT_STRIPE_VERSION });
    return redirect(session.url);
  } catch (error) {
    return problem("Checkout isn't available", `${esc(error.message)} Please try again later, or use the <a href="/contact/">contact form</a>.`, 503);
  }
}

async function completedPass(sessionId) {
  if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId)) return null;
  const session = await stripeCall("GET", `checkout/sessions/${sessionId}`).catch(() => null);
  if (!session || session.status !== "complete" || session.payment_status !== "paid") return null;
  return { session, key: licenseKeyForSession(sessionId) };
}

// Where the Pro package is downloaded from: the site the buyer is on (so
// Cloudflare Pages, previews and Netlify each serve their own copy), falling
// back to PUBLIC_URL.
function siteOrigin(req) {
  try {
    const origin = new URL(req.url).origin;
    if (/^https?:\/\//.test(origin)) return origin;
  } catch {}
  return publicUrl();
}

const cmdBox = (label, command) =>
  `<div class="cmd"><span class="p">${esc(label)}</span><span>${esc(command)}</span><button class="copy" type="button" data-copy="${esc(command)}" aria-label="Copy: ${esc(command)}"><span>Copy</span></button></div>`;

/** Two-step setup shown on /pro/activate after the key. */
export function setupSteps(req, key) {
  const pkg = `${siteOrigin(req)}/pro/${PRO_PACKAGE}`;
  const activate = `npx -y ${pkg} pro activate ${key}`;
  const sync = `npx -y ${pkg} pro sync-files --enable`;
  return `      <div class="panel setup-steps">
        <h2>Set up Pro in two steps</h2>
        <p class="note">Open a terminal (Terminal on Mac, PowerShell on Windows) and paste each command. You need <a href="https://nodejs.org/" rel="noopener">Node.js 20 or newer</a>.</p>
        <ol>
          <li><p><b>Turn on your Pro pass.</b> This saves your key on this computer.</p>
            ${cmdBox("1", activate)}</li>
          <li><p><b>Optional:</b> keep course PDFs and slides sorted automatically into Term / Course / Module folders.</p>
            ${cmdBox("2", sync)}</li>
        </ol>
        <p class="note">Package: <a href="/pro/brightspace-mcp-pro.tgz" download>${PRO_PACKAGE}</a>. Questions? Use the <a href="/contact/">contact form</a>.</p>
      </div>`;
}

export async function activatePage(req) {
  const sessionId = new URL(req.url).searchParams.get("session_id") || "";
  if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId)) return problem("Missing payment", "This page needs the link Stripe sent you back with.");
  let session;
  try {
    session = await stripeCall("GET", `checkout/sessions/${sessionId}`);
  } catch {
    return problem("Couldn't find that payment", "If you just paid, refresh this page in a few seconds.", 404);
  }
  if (session.status !== "complete" || session.payment_status !== "paid") {
    return problem("Payment not finished", "Stripe hasn't confirmed the payment yet. Refresh this page in a few seconds.", 402);
  }
  const key = licenseKeyForSession(sessionId);
  const plan = planFromSession(session);
  const expiresAt = addMonths(session.created ?? Math.floor(Date.now() / 1000), plan.months);
  return page("Your Pro pass", `
    <span class="kicker">${esc(plan.name)} · active until ${esc(fmtDate(expiresAt))}</span>
      <h1>You're in. Here's your <em>Pro key.</em></h1>
      <p class="lede">This was a one-time payment. Nothing renews and there is nothing to cancel.</p>
      <div class="cmd big"><span class="p">key</span><span>${esc(key)}</span><button class="copy" type="button" data-copy="${esc(key)}"><span>Copy</span></button></div>
      <p class="note">Save this key. You'll use it to turn on Pro. The free local MCP servers keep working without any key.</p>
${setupSteps(req, key)}
      <div class="cta-row"><a class="btn primary" href="/more-mcps/">Back to the free tools</a><a class="btn" href="/contact/">Need help?</a></div>`);
}

// Kept for links from the old subscription launch. Only hands out a key after a paid checkout.
export async function windowsSetupFile(req) {
  const done = await completedPass(new URL(req.url).searchParams.get("session_id") || "");
  if (!done) return problem("Download not available", "This link only works after checkout.", 404);
  return redirect(`${publicUrl()}/pro/activate?session_id=${encodeURIComponent(new URL(req.url).searchParams.get("session_id"))}`);
}

export async function license(req) {
  const { key } = await readBody(req);
  let parsed;
  try {
    parsed = parseKey(key);
  } catch {
    return json({ active: false, status: "unavailable" }, 503);
  }
  if (!parsed) return json({ active: false, status: "invalid" }, 404);
  try {
    if (parsed.kind === "pass") return json(await passStatus(parsed.sessionId));
    const sub = await stripeCall("GET", `subscriptions/${parsed.subscriptionId}`);
    return json({ active: ["active", "trialing"].includes(sub.status), status: sub.status, periodEnd: periodEnd(sub), legacy: true });
  } catch (error) {
    if (error.status === 404) return json({ active: false, status: "invalid" }, 404);
    return json({ active: false, status: "unavailable" }, 503);
  }
}

/** One-time passes have no subscription to manage. Show the pass status instead. */
export async function manage(req) {
  const { key } = await readBody(req);
  let parsed = null;
  try {
    parsed = parseKey(key);
  } catch {
    // fall through to the error page
  }
  if (!parsed) return problem("That key isn't valid", "Check the key you saved after paying, or use the <a href=\"/contact/\">contact form</a>.");
  try {
    if (parsed.kind === "pass") {
      const s = await passStatus(parsed.sessionId);
      return page("Your Pro pass", `
        <span class="kicker">Your pass</span>
          <h1>${esc(s.planName)}</h1>
          <p class="lede">Status: <b>${esc(s.status)}</b>. ${s.active ? "Active until" : "Ended"} ${esc(fmtDate(s.expiresAt))}.</p>
          <p class="note">Passes are one-time payments, so there is no subscription to cancel. For a refund question, use the <a href="/contact/">contact form</a>.</p>
          <div class="cta-row"><a class="btn" href="/pro/">Back to Pro</a></div>`);
    }
    const sub = await stripeCall("GET", `subscriptions/${parsed.subscriptionId}`);
    const portal = await stripeCall("POST", "billing_portal/sessions", {
      customer: sub.customer,
      return_url: `${publicUrl()}/pro/`,
      configuration: env("STRIPE_PORTAL_CONFIG") || undefined,
    });
    return redirect(portal.url);
  } catch (error) {
    return problem("Couldn't open your pass", `${esc(error.message)} Use the <a href="/contact/">contact form</a> and we'll sort it out.`, 503);
  }
}

// ---------- privacy-light analytics ----------
// Counts anonymous events only: event name, page path and a short label.
// No cookies, no IP address, no email, no identifiers. Output goes to the
// function log, where it can be counted.

const EVENTS = new Set(["page_view", "install_copy", "install_download", "pro_click", "pro_waitlist", "pro_checkout"]);

export async function event(req) {
  const raw = await req.text();
  if (raw.length > 1000) return new Response(null, { status: 204, headers: HEADERS });
  let body = {};
  try { body = JSON.parse(raw); } catch { body = {}; }
  const name = EVENTS.has(body.event) ? body.event : null;
  if (name) {
    const path = typeof body.path === "string" && body.path.startsWith("/") ? body.path.split(/[?#]/)[0].slice(0, 120) : "/";
    const label = typeof body.label === "string" ? body.label.replace(/[^A-Za-z0-9_.:-]/g, "").slice(0, 60) : "";
    console.log(JSON.stringify({ analytics: name, path, label }));
  }
  return new Response(null, { status: 204, headers: HEADERS });
}
