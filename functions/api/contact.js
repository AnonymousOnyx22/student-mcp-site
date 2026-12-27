// Contact form and Pro early-access waitlist for Cloudflare Pages.
// Replaces Netlify Forms (data-netlify), which Cloudflare Pages does not process.
//
// POST /api/contact  (form-urlencoded from the site, or JSON)
//   form=contact       email, topic, message
//   form=pro-waitlist  email, lms, plan
//
// Delivery:
//   - CONTACT_WEBHOOK_URL set: the submission is POSTed there as JSON. On a 2xx
//     reply the browser is redirected (303) to /contact/sent/ or /pro/thanks/.
//     If the webhook fails, the visitor gets a page that says it was NOT sent,
//     with the message kept so they can retry or use the fallback.
//   - No webhook: nothing can store the message, so the visitor gets a page
//     that says it was NOT sent and offers a prefilled GitHub issue (and a
//     mailto link if CONTACT_EMAIL is set). Messages are never silently dropped.
import { env, useEnv } from "../../netlify/lib/pro.mjs";

const ISSUES_URL = "https://github.com/AnonymousOnyx22/student-mcp-site/issues/new";
const TOPICS = ["Bug or question", "Privacy or data deletion", "Pro pass or payment", "Something else"];
const LMS = ["Brightspace", "Canvas", "Moodle", "Google Classroom", "Other / not sure"];
const PLANS = { semester: "Semester Pass ($4 CAD, 4 months)", year: "Full-Year Pass ($9 CAD, 12 months)", unsure: "Not sure yet" };
const MAX_BODY = 32 * 1024;
const EMAIL_RE = /^[^\s@<>()\[\],;:"]+@[^\s@<>()\[\],;:"]+\.[^\s@<>()\[\],;:"]{2,}$/;

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function wantsJson(req) {
  const accept = req.headers.get("accept") || "";
  const type = req.headers.get("content-type") || "";
  return /application\/json/i.test(type) || (/application\/json/i.test(accept) && !/text\/html/i.test(accept));
}

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });

function page({ title, kicker, heading, lede, body = "", status = 200 }) {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} | Student MCP</title>
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="#f8f7f4">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%23111315'/%3E%3Ctext x='32' y='46' font-family='Georgia,serif' font-size='42' fill='%23f8f7f4' text-anchor='middle'%3ES%3C/text%3E%3Ccircle cx='50' cy='50' r='5' fill='%2360a5fa'/%3E%3C/svg%3E">
<link rel="stylesheet" href="/hub.css">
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
    <nav aria-label="Main"><a href="/#setup">Set up</a><a href="/more-mcps/">All 14 tools</a><a href="/pro/">Pro</a><a class="cta pass-cta" href="/pro/#passes" data-track="pro_click" data-track-label="nav_pass">$4 CAD Semester Pass</a><a class="cta" href="/#setup">Get started free</a></nav>
  </div>
</header>
<main>
<div class="wrap">
  <p class="crumbs"><a href="/">Home</a> / <a href="/contact/">Contact</a></p>
  <div class="page-hero">
    <span class="kicker">${esc(kicker)}</span>
    <h1>${heading}</h1>
    <p class="lede">${lede}</p>
  </div>
${body}
</div>
</main>
<footer>
  <div class="wrap">
    <p class="foot-pass">Optional Pro is a one-time pass: <a href="/pro/#passes">$4 CAD Semester Pass</a> (4 months) or <a href="/pro/#passes">$9 CAD Full-Year Pass</a> (12 months). No subscription, no auto-renewal. The 14 tools stay free.</p>
    <p><strong>Student MCP</strong>, built by AnonymousOnyx22, a student developer. Not affiliated with D2L, Instructure, Moodle or Google.
    · <a href="/">Home</a> · <a href="/more-mcps/">All 14 tools</a> · <a href="/pro/">Pro</a> · <a href="/contact/">Contact</a> · <a href="/privacy/">Privacy</a> · <a href="/terms/">Terms</a> · <a href="https://github.com/AnonymousOnyx22/student-mcp-site">GitHub</a></p>
  </div>
</footer>
</body>
</html>
`;
  return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}

async function readFields(req) {
  const len = Number(req.headers.get("content-length") || 0);
  if (len > MAX_BODY) return { error: "That message is too long." };
  const raw = await req.text();
  if (raw.length > MAX_BODY) return { error: "That message is too long." };
  const type = req.headers.get("content-type") || "";
  if (/application\/json/i.test(type)) {
    try {
      const obj = JSON.parse(raw || "{}");
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) return { error: "Send a JSON object." };
      const out = {};
      for (const [k, v] of Object.entries(obj)) if (typeof v === "string" || typeof v === "number") out[k] = String(v);
      return { fields: out };
    } catch {
      return { error: "That JSON could not be read." };
    }
  }
  if (/multipart\/form-data/i.test(type)) {
    try {
      const fd = await new Response(raw, { headers: { "content-type": type } }).formData();
      const out = {};
      for (const [k, v] of fd.entries()) if (typeof v === "string") out[k] = v;
      return { fields: out };
    } catch {
      return { error: "That form could not be read." };
    }
  }
  return { fields: Object.fromEntries(new URLSearchParams(raw)) };
}

const clean = (v, max) => String(v ?? "").replace(/\r\n?/g, "\n").trim().slice(0, max + 1);

export function validate(fields) {
  const form = fields.form === "pro-waitlist" || fields["form-name"] === "pro-waitlist" ? "pro-waitlist" : "contact";
  const errors = [];
  const email = clean(fields.email, 254);
  if (!email) errors.push("Enter your email so we can reply.");
  else if (email.length > 254 || !EMAIL_RE.test(email)) errors.push("That email address doesn't look right.");
  const data = { form, email };
  if (form === "contact") {
    const topic = clean(fields.topic, 60) || TOPICS[0];
    data.topic = TOPICS.includes(topic) ? topic : "Something else";
    data.message = clean(fields.message, 5000);
    if (!data.message) errors.push("Write a message.");
    else if (data.message.length > 5000) errors.push("Keep the message under 5,000 characters.");
  } else {
    const lms = clean(fields.lms, 40) || LMS[0];
    data.lms = LMS.includes(lms) ? lms : "Other / not sure";
    const plan = clean(fields.plan, 20) || "unsure";
    data.plan = Object.hasOwn(PLANS, plan) ? plan : "unsure";
  }
  const honeypot = clean(fields.company, 200) !== "";
  return { form, data, errors, honeypot };
}

function summary(data) {
  if (data.form === "contact") return `Topic: ${data.topic}\nReply to: ${data.email}\n\n${data.message}`;
  return `Pro early-access list\nEmail: ${data.email}\nSchool platform: ${data.lms}\nPass: ${PLANS[data.plan]}`;
}

export function fallbackLinks(data) {
  const isContact = data.form === "contact";
  const title = isContact ? `Contact: ${data.topic}` : "Pro early-access list";
  let text = summary(data);
  if (text.length > 4000) text = text.slice(0, 4000) + "\n[message shortened]";
  const issue = `${ISSUES_URL}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(text)}`;
  const to = env("CONTACT_EMAIL");
  const mailto = to && EMAIL_RE.test(to)
    ? `mailto:${to}?subject=${encodeURIComponent(isContact ? `Student MCP: ${data.topic}` : "Student MCP Pro early access")}&body=${encodeURIComponent(text)}`
    : "";
  return { issue, mailto, text: summary(data) };
}

function backLink(form) {
  return form === "contact" ? "/contact/" : "/pro/#passes";
}

function notSentPage(data, { reason, status }) {
  const { issue, mailto, text } = fallbackLinks(data);
  const isContact = data.form === "contact";
  const privacy = isContact && data.topic === "Privacy or data deletion";
  const buttons = [
    mailto ? `<a class="btn primary" href="${esc(mailto)}">Send it by email</a>` : "",
    `<a class="btn${mailto ? "" : " primary"}" href="${esc(issue)}" rel="noopener">Open a prefilled GitHub issue</a>`,
    `<a class="btn" href="${backLink(data.form)}">Go back</a>`,
  ].filter(Boolean).join("");
  return page({
    status,
    title: isContact ? "Message not sent yet" : "Not on the list yet",
    kicker: isContact ? "Contact" : "Pro",
    heading: isContact ? "Not sent <em>yet.</em>" : "Not on the list <em>yet.</em>",
    lede: `${esc(reason)} Nothing was lost: what you entered is below, ready to send another way.`,
    body: `  <section>
    <div class="cta-row">${buttons}</div>
    <p class="note">GitHub issues are public, so leave out anything private${privacy ? ", including personal details for a privacy or deletion request" : ""}. ${mailto ? "" : "You can also paste your text into a new issue yourself."}</p>
    <label style="display:block;margin-top:1rem">Your ${isContact ? "message" : "details"}<textarea rows="${isContact ? 8 : 5}" readonly style="width:100%;font:inherit">${esc(text)}</textarea></label>
  </section>`,
  });
}

function errorPage(form, errors, status = 400) {
  return page({
    status,
    title: "Check your message",
    kicker: form === "contact" ? "Contact" : "Pro",
    heading: "Please check <em>that.</em>",
    lede: errors.map(esc).join(" "),
    body: `  <section><div class="cta-row"><a class="btn primary" href="${backLink(form)}">Go back and try again</a></div></section>`,
  });
}

async function deliver(url, data) {
  let target;
  try { target = new URL(url); } catch { return false; }
  if (target.protocol !== "https:" && !(target.protocol === "http:" && /^(localhost|127\.0\.0\.1)$/.test(target.hostname))) return false;
  const payload = { ...data, ...(data.plan ? { planLabel: PLANS[data.plan] } : {}), text: summary(data), source: "student-mcp-site", submittedAt: new Date().toISOString() };
  try {
    const res = await fetch(target, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/plain, */*" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function handleContact(req) {
  const asJson = wantsJson(req);
  const read = await readFields(req);
  if (read.error) return asJson ? json(413, { ok: false, delivered: false, error: read.error }) : errorPage("contact", [read.error], 413);
  const { form, data, errors, honeypot } = validate(read.fields);
  const done = form === "contact" ? "/contact/sent/" : "/pro/thanks/";
  if (errors.length) return asJson ? json(400, { ok: false, delivered: false, errors }) : errorPage(form, errors);
  // Bots that fill the hidden field get the normal thank-you page; nothing is forwarded.
  if (honeypot) return asJson ? json(200, { ok: true, delivered: false }) : Response.redirect(new URL(done, req.url), 303);

  const webhook = env("CONTACT_WEBHOOK_URL");
  if (webhook) {
    if (await deliver(webhook, data)) {
      return asJson ? json(200, { ok: true, delivered: true, next: done }) : Response.redirect(new URL(done, req.url), 303);
    }
    const reason = "Sorry, we couldn't deliver this just now.";
    if (asJson) return json(502, { ok: false, delivered: false, error: reason, fallback: fallbackLinks(data) });
    return notSentPage(data, { reason, status: 502 });
  }
  const reason = "This form can't deliver messages on its own right now.";
  if (asJson) return json(200, { ok: true, delivered: false, message: reason, fallback: fallbackLinks(data) });
  return notSentPage(data, { reason, status: 200 });
}

export async function onRequest(context) {
  useEnv(context.env);
  const req = context.request;
  if (req.method === "POST") return handleContact(req);
  if (req.method === "GET" || req.method === "HEAD") return Response.redirect(new URL("/contact/", req.url), 303);
  return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD, POST" } });
}
