import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

process.env.LICENSE_SECRET = "test-secret-test-secret-test-secret-0123";
process.env.STRIPE_SECRET_KEY = "sk_test_x";
process.env.PUBLIC_URL = "https://brightspacemcp.com";
delete process.env.STRIPE_PRICE_SEMESTER;
delete process.env.STRIPE_PRICE_YEAR;

const lib = await import("../netlify/lib/pro.mjs");
const { licenseKeyFor, licenseKeyForSession, subscriptionFromKey, parseKey, addMonths, PLANS } = lib;
const handler = (await import("../netlify/functions/pro.mjs")).default;

let stripe;
beforeEach(() => {
  process.env.STRIPE_SECRET_KEY = "sk_test_x";
  process.env.LICENSE_SECRET = "test-secret-test-secret-test-secret-0123";
  stripe = { calls: [], responses: {} };
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const path = u.pathname.replace("/v1/", "") + (u.search || "");
    stripe.calls.push({ path, method: init.method, body: init.body?.toString(), headers: init.headers ?? {} });
    const key = `${init.method} ${path}`;
    const bare = `${init.method} ${u.pathname.replace("/v1/", "")}`;
    const [status, body] = stripe.responses[key] ?? stripe.responses[bare] ?? [404, { error: { message: "No such thing" } }];
    return new Response(JSON.stringify(body), { status });
  };
});

afterEach(() => {
  process.env.STRIPE_SECRET_KEY = "sk_test_x";
});

const post = (path, body, type = "application/json") =>
  handler(new Request(`https://brightspacemcp.com${path}`, {
    method: "POST",
    headers: { "content-type": type },
    body: type === "application/json" ? JSON.stringify(body) : new URLSearchParams(body).toString(),
  }));

const paidSession = (plan, created) => ({
  status: "complete",
  payment_status: "paid",
  created,
  metadata: { plan },
  amount_total: PLANS[plan].amount,
  payment_intent: "pi_123",
});

test("pass keys round-trip, match the Pro client pattern, and reject tampering", () => {
  const key = licenseKeyForSession("cs_test_a1B2_c3");
  assert.match(key, /^bmp_[A-Za-z0-9]+_[A-Za-z0-9_-]{16,}$/);
  assert.deepEqual(parseKey(key), { kind: "pass", sessionId: "cs_test_a1B2_c3" });
  assert.equal(parseKey(key.slice(0, -2) + "zz"), null);
  assert.equal(parseKey("bmp_x_short"), null);
  assert.equal(parseKey(undefined), null);
});

test("legacy subscription keys still parse", () => {
  const key = licenseKeyFor("sub_1ABCdef");
  assert.match(key, /^bmp_1ABCdef_[A-Za-z0-9_-]{24}$/);
  assert.equal(subscriptionFromKey(key), "sub_1ABCdef");
  assert.equal(subscriptionFromKey(key.replace("1ABCdef", "1ABCdeg")), null);
});

test("addMonths adds calendar months and clamps month ends", () => {
  const jan31 = Date.UTC(2026, 0, 31, 12) / 1000;
  assert.equal(new Date(addMonths(jan31, 1) * 1000).toISOString(), "2026-02-28T12:00:00.000Z");
  const oct15 = Date.UTC(2026, 9, 15) / 1000;
  assert.equal(new Date(addMonths(oct15, 4) * 1000).toISOString(), "2027-02-15T00:00:00.000Z");
  assert.equal(new Date(addMonths(oct15, 12) * 1000).toISOString(), "2027-10-15T00:00:00.000Z");
});

test("checkout creates a one-time payment session for the chosen pass", async () => {
  stripe.responses["POST checkout/sessions"] = [200, { url: "https://checkout.stripe.com/c/pay/cs_1" }];
  const res = await post("/api/checkout", { plan: "year" }, "form");
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "https://checkout.stripe.com/c/pay/cs_1");
  const body = new URLSearchParams(stripe.calls[0].body);
  assert.equal(body.get("mode"), "payment");
  assert.equal(body.get("metadata[plan]"), "year");
  assert.equal(body.get("line_items[0][price_data][currency]"), "cad");
  assert.equal(body.get("line_items[0][price_data][unit_amount]"), "900");
  assert.equal(body.get("success_url"), "https://brightspacemcp.com/pro/activate?session_id={CHECKOUT_SESSION_ID}");
  assert.equal(body.get("subscription_data[trial_period_days]"), null);

  await post("/api/checkout", { plan: "semester" });
  const sem = new URLSearchParams(stripe.calls[1].body);
  assert.equal(sem.get("line_items[0][price_data][unit_amount]"), "400");
  assert.equal(sem.get("mode"), "payment");
});

test("checkout brands the Stripe page as Payment Holdings with the paper-and-ink colors", async () => {
  stripe.responses["POST checkout/sessions"] = [200, { url: "https://checkout.stripe.com/c/pay/cs_brand" }];
  for (const plan of ["semester", "year"]) {
    await post("/api/checkout", { plan });
    const call = stripe.calls.at(-1);
    assert.equal(call.path, "checkout/sessions");
    const body = new URLSearchParams(call.body);
    assert.equal(body.get("branding_settings[display_name]"), "Payment Holdings");
    assert.equal(body.get("branding_settings[background_color]"), "#f8f7f4");
    assert.equal(body.get("branding_settings[button_color]"), "#1d4ed8");
    assert.equal(call.headers["stripe-version"], "2025-09-30.clover");
  }
});

test("other Stripe calls keep the account's default API version", async () => {
  process.env.STRIPE_PRICE_SEMESTER = "price_sem";
  stripe.responses["GET prices/price_sem"] = [200, { id: "price_sem", unit_amount: 400, currency: "cad", active: true }];
  stripe.responses["POST checkout/sessions"] = [200, { url: "https://checkout.stripe.com/c/pay/cs_v" }];
  await post("/api/checkout", { plan: "semester" });
  delete process.env.STRIPE_PRICE_SEMESTER;
  const priceCall = stripe.calls.find((c) => c.path === "prices/price_sem");
  assert.ok(priceCall, "price lookup happened");
  assert.equal(priceCall.headers["stripe-version"], undefined);

  const created = Math.floor(Date.now() / 1000);
  stripe.responses["GET checkout/sessions/cs_done"] = [200, paidSession("semester", created)];
  await handler(new Request("https://brightspacemcp.com/pro/activate?session_id=cs_done"));
  const getCall = stripe.calls.find((c) => c.path === "checkout/sessions/cs_done");
  assert.ok(getCall, "session lookup happened");
  assert.equal(getCall.headers["stripe-version"], undefined);
});

test("checkout uses a configured Stripe price id only while it charges the current price", async () => {
  process.env.STRIPE_PRICE_SEMESTER = "price_sem";
  stripe.responses["POST checkout/sessions"] = [200, { url: "https://checkout.stripe.com/c/pay/cs_2" }];
  stripe.responses["GET prices/price_sem"] = [200, { id: "price_sem", unit_amount: 400, currency: "cad", active: true }];
  await post("/api/checkout", {});
  let body = new URLSearchParams(stripe.calls.at(-1).body);
  assert.equal(body.get("line_items[0][price]"), "price_sem");
  assert.equal(body.get("metadata[plan]"), "semester");

  // A Price left over from the old $9 CAD Semester Pass is ignored.
  stripe.responses["GET prices/price_sem"] = [200, { id: "price_sem", unit_amount: 900, currency: "cad", active: true }];
  await post("/api/checkout", {});
  delete process.env.STRIPE_PRICE_SEMESTER;
  body = new URLSearchParams(stripe.calls.at(-1).body);
  assert.equal(body.get("line_items[0][price]"), null);
  assert.equal(body.get("line_items[0][price_data][unit_amount]"), "400");
  assert.equal(body.get("line_items[0][price_data][currency]"), "cad");
});

test("plan amounts are $4 CAD semester and $9 CAD full year", () => {
  assert.equal(PLANS.semester.amount, 400);
  assert.equal(PLANS.year.amount, 900);
  assert.equal(PLANS.semester.currency, "cad");
  assert.equal(PLANS.year.currency, "cad");
});

test("without Stripe, checkout sends students back to the passes and status says waitlist", async () => {
  delete process.env.STRIPE_SECRET_KEY;
  const res = await post("/api/checkout", { plan: "year" });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "https://brightspacemcp.com/pro/?checkout=unavailable&plan=year#passes");
  assert.equal(stripe.calls.length, 0);
  const status = await (await handler(new Request("https://brightspacemcp.com/api/pro-status"))).json();
  assert.equal(status.checkoutEnabled, false);
  assert.equal(status.mode, "waitlist");
});

test("pro-status reports checkout when Stripe is configured", async () => {
  const status = await (await handler(new Request("https://brightspacemcp.com/api/pro-status"))).json();
  assert.equal(status.checkoutEnabled, true);
  assert.deepEqual(status.plans.map((p) => [p.id, p.amount, p.months, p.currency]), [["semester", 400, 4, "CAD"], ["year", 900, 12, "CAD"]]);
});

test("activation page shows the pass key only for a paid checkout", async () => {
  const created = Math.floor(Date.now() / 1000) - 60;
  stripe.responses["GET checkout/sessions/cs_done"] = [200, paidSession("semester", created)];
  stripe.responses["GET checkout/sessions/cs_open"] = [200, { status: "open", payment_status: "unpaid" }];
  const ok = await handler(new Request("https://brightspacemcp.com/pro/activate?session_id=cs_done"));
  assert.equal(ok.status, 200);
  const html = await ok.text();
  assert.ok(html.includes(licenseKeyForSession("cs_done")));
  assert.ok(html.includes("Semester Pass"));
  assert.match(html, /<body class="hub">/);
  assert.match(html, /href="\/hub\.css"/);
  assert.match(html, /<header class="nav">/);
  assert.doesNotMatch(html, /styles\.css|Brightspace D2L MCP Server/);
  assert.equal((await handler(new Request("https://brightspacemcp.com/pro/activate?session_id=cs_open"))).status, 402);
  assert.equal((await handler(new Request("https://brightspacemcp.com/pro/activate?session_id=<script>"))).status, 400);
});

test("license check is active until expiresAt, then expired", async () => {
  const now = Math.floor(Date.now() / 1000);
  const created = now - 30 * 86400;
  stripe.responses["GET checkout/sessions/cs_sem"] = [200, paidSession("semester", created)];
  stripe.responses["GET payment_intents/pi_123?expand[]=latest_charge"] = [200, { latest_charge: { refunded: false, disputed: false } }];
  const key = licenseKeyForSession("cs_sem");
  const res = await post("/api/license", { key });
  const body = await res.json();
  assert.equal(body.active, true);
  assert.equal(body.status, "active");
  assert.equal(body.plan, "semester");
  assert.equal(body.expiresAt, addMonths(created, 4));
  assert.equal(body.periodEnd, body.expiresAt);

  const old = now - 200 * 86400;
  stripe.responses["GET checkout/sessions/cs_sem"] = [200, paidSession("semester", old)];
  const expired = await (await post("/api/license", { key })).json();
  assert.equal(expired.active, false);
  assert.equal(expired.status, "expired");

  stripe.responses["GET checkout/sessions/cs_sem"] = [200, paidSession("year", old)];
  const year = await (await post("/api/license", { key })).json();
  assert.equal(year.active, true);
  assert.equal(year.expiresAt, addMonths(old, 12));
});

test("refunded passes are inactive, and forged keys never reach Stripe", async () => {
  const created = Math.floor(Date.now() / 1000) - 60;
  stripe.responses["GET checkout/sessions/cs_ref"] = [200, paidSession("semester", created)];
  stripe.responses["GET payment_intents/pi_123?expand[]=latest_charge"] = [200, { latest_charge: { refunded: true } }];
  const body = await (await post("/api/license", { key: licenseKeyForSession("cs_ref") })).json();
  assert.equal(body.active, false);
  assert.equal(body.status, "refunded");

  const before = stripe.calls.length;
  const forged = await post("/api/license", { key: "bmp_9Zz_AAAAAAAAAAAAAAAAAAAAAAAA" });
  assert.equal(forged.status, 404);
  assert.equal(stripe.calls.length, before);
});

test("legacy subscription license checks still work", async () => {
  stripe.responses["GET subscriptions/sub_9Zz"] = [200, { status: "active", current_period_end: 1790000000, customer: "cus_1" }];
  const res = await post("/api/license", { key: licenseKeyFor("sub_9Zz") });
  assert.deepEqual(await res.json(), { active: true, status: "active", periodEnd: 1790000000, legacy: true });
});

test("manage shows a one-time pass instead of a billing portal", async () => {
  const created = Math.floor(Date.now() / 1000) - 60;
  stripe.responses["GET checkout/sessions/cs_done"] = [200, paidSession("year", created)];
  const res = await post("/api/manage", { key: licenseKeyForSession("cs_done") }, "form");
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes("Full-Year Pass"));
  assert.ok(!stripe.calls.some((c) => c.path.startsWith("billing_portal")));
  assert.equal((await post("/api/manage", { key: "nope" })).status, 400);
});

test("only POST is accepted on the API", async () => {
  assert.equal((await handler(new Request("https://brightspacemcp.com/api/license"))).status, 405);
});

test("analytics accepts known events and ignores the rest", async () => {
  const ok = await handler(new Request("https://brightspacemcp.com/api/event", { method: "POST", body: JSON.stringify({ event: "page_view", path: "/pro/?email=a@b.c" }) }));
  assert.equal(ok.status, 204);
  const bad = await handler(new Request("https://brightspacemcp.com/api/event", { method: "POST", body: "not json" }));
  assert.equal(bad.status, 204);
});

test("site copy, redirects and pass checkout forms", () => {
  const toml = readFileSync(new URL("../netlify.toml", import.meta.url), "utf8");
  assert.doesNotMatch(toml, /from = "\/pro"/);
  assert.doesNotMatch(toml, /from = "\/api\/\*"/);
  const pro = readFileSync(new URL("../pro/index.html", import.meta.url), "utf8");
  assert.equal((pro.match(/<form method="POST" action="\/api\/checkout"/g) || []).length, 2);
  assert.match(pro, /Buy Semester Pass · \$4 CAD/);
  assert.match(pro, /Buy Full-Year Pass · \$9 CAD/);
  assert.doesNotMatch(pro, /data-netlify/);
  assert.match(pro, /\$4 CAD/);
  assert.match(pro, /\$9 CAD/);
  assert.doesNotMatch(pro, /\$19 CAD/);
  assert.match(pro, /Discord webhook, ntfy or email/);
  assert.doesNotMatch(pro, /Discord DM/);
  const more = readFileSync(new URL("../more-mcps/index.html", import.meta.url), "utf8");
  assert.equal((more.match(/class="card"/g) || []).length, 14);
  assert.match(more, /100% free, open source and read-only/);
  const home = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(home, /href="\/pro\/"/);
  assert.match(home, /analytics\.js/);
});

test("home page leads as the unified Student MCP hub", () => {
  const home = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(home, /<title>Student MCP:/);
  assert.match(home, /<\/span>Student MCP<\/a>/);
  assert.doesNotMatch(home, /<h1[^>]*>Brightspace MCP/);
  for (const lms of ["Brightspace", "Canvas", "Moodle", "Google Classroom"]) assert.ok(home.includes(lms), lms);
  for (const id of ["brightspace", "canvas", "moodle", "classroom"]) {
    assert.ok(home.includes(`data-lms="${id}"`), `tab ${id}`);
    assert.ok(home.includes(`data-lms-panel="${id}"`), `panel ${id}`);
  }
  assert.match(home, /npx -y brightspace-d2l-mcp setup/);
  assert.match(home, /npx -y canvas-lms-student-mcp setup/);
  for (const pkg of ["gpa-calculator-mcp", "student-citations-mcp", "study-planner-mcp", "paper-finder-student-mcp", "syllabus-calendar-mcp", "bibtex-reference-manager-mcp", "open-textbook-finder-mcp", "stem-calc-student-mcp", "essay-stats-mcp", "job-tracker-student-mcp"]) {
    assert.ok(home.includes(pkg), pkg);
  }
  assert.match(home, /\$4 CAD/);
  assert.match(home, /\$9 CAD/);
  assert.doesNotMatch(home, /\$19 CAD/);
  assert.match(home, /href="\/brightspace-setup\.cmd"/);
  assert.match(home, /install\.sh/);
  const js = readFileSync(new URL("../site.js", import.meta.url), "utf8");
  assert.match(js, /data-lms-picker/);
});

const KEPT_PAGES = ["index.html", "more-mcps/index.html", "pro/index.html", "pro/thanks/index.html", "contact/index.html", "contact/sent/index.html", "privacy/index.html", "terms/index.html", "404.html"];
const REMOVED = ["brightspace-mcp", "schools", "claude", "chatgpt", "compare", "install", "start"];
const root = new URL("../", import.meta.url);

test("old Brightspace-only pages and unused assets are gone", async () => {
  const { existsSync } = await import("node:fs");
  for (const d of [...REMOVED, "styles.css", "demo.gif", "social", "how-it-works.svg", "setup.svg"]) {
    assert.equal(existsSync(new URL(d, root)), false, `${d} should be deleted`);
  }
  for (const f of ["brightspace-setup.cmd", "install.sh"]) assert.ok(existsSync(new URL(f, root)), f);
});

test("every kept page uses the paper-and-ink design, shared navbar and footer", () => {
  for (const f of KEPT_PAGES) {
    const html = readFileSync(new URL(f, root), "utf8");
    assert.match(html, /<body class="hub">/, f);
    assert.match(html, /href="\/hub\.css"/, f);
    assert.match(html, /src="\/hub-motion\.js"/, f);
    assert.doesNotMatch(html, /styles\.css/, f);
    assert.match(html, /<header class="nav">[\s\S]*Set up[\s\S]*All 14 tools[\s\S]*Pro[\s\S]*Get started free[\s\S]*<\/header>/, f);
    for (const link of ["/", "/more-mcps/", "/pro/", "/contact/", "/privacy/", "/terms/", "https://github.com/AnonymousOnyx22/student-mcp-site"]) {
      assert.ok(html.includes(`<a href="${link}">`), `${f} footer link ${link}`);
    }
  }
  const contact = readFileSync(new URL("contact/index.html", root), "utf8");
  assert.match(contact, /name="contact"/);
  assert.match(contact, /action="\/api\/contact"/);
  assert.doesNotMatch(contact, /data-netlify/);
});

test("no dead internal links, removed pages, old prices or stale branding anywhere", async () => {
  const { readdirSync, statSync, existsSync } = await import("node:fs");
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if ([".git", "node_modules", ".netlify", ".wrangler", "dist"].includes(name)) continue;
      const isDir = statSync(new URL(name, dir)).isDirectory();
      const full = new URL(name + (isDir ? "/" : ""), dir);
      if (isDir) walk(full);
      else if (/\.(html|txt|xml|js|mjs|toml|md|cmd|sh)$/.test(name)) files.push(full);
    }
  };
  walk(root);
  const removedRe = new RegExp(`(^|["'(\\s])/(${REMOVED.join("|")})(/|["'#?\\s)]|$)`);
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    const label = file.pathname.slice(root.pathname.length);
    if (!label.startsWith("tests/")) {
      if (/\.(html|txt|xml)$/.test(label)) assert.doesNotMatch(text, /student-mcp-hub/i, label);
      assert.doesNotMatch(text, /Brightspace D2L MCP Server/, label);
      assert.doesNotMatch(text, /24\/7|phone alerts/i, label);
      assert.doesNotMatch(text, /\$19 CAD/, label);
    }
    if (!label.startsWith("tests/")) assert.doesNotMatch(text, removedRe, `${label} links to a removed page`);
    if (!label.endsWith(".html") && !label.endsWith("pro.mjs")) continue;
    for (const m of text.matchAll(/(?:href|src|action)="(\/[^"#?]*)/g)) {
      const target = m[1];
      if (target.startsWith("/api/") || target === "/pro/activate") continue;
      const rel = target.replace(/^\//, "") + (target.endsWith("/") ? "index.html" : "");
      assert.ok(existsSync(new URL(rel, root)), `${label} -> ${target} is missing`);
    }
  }
  for (const f of ["sitemap.xml", "llms.txt"]) {
    const text = readFileSync(new URL(f, root), "utf8");
    for (const m of text.matchAll(/https:\/\/brightspacemcp\.com(\/[^\s)<]*)/g)) {
      const target = m[1].replace(/[,.;:]+$/, "").split("#")[0];
      const rel = target.replace(/^\//, "") + (target.endsWith("/") ? "index.html" : "");
      assert.ok(existsSync(new URL(rel, root)), `${f} -> ${target} is missing`);
    }
  }
});

test("removed sections stay removed and the provider marquee is in place", () => {
  const home = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const pro = readFileSync(new URL("../pro/index.html", import.meta.url), "utf8");
  assert.doesNotMatch(home, /Three steps, then you just ask|id="how"/);
  assert.doesNotMatch(home, /id="metrics"|by the numbers/i);
  for (const [label, html] of [["home", home], ["pro", pro]]) {
    assert.doesNotMatch(html, /Study tools \(no school login\)/, label);
    for (const grp of ["School platforms", "The basics", "Pro extras"]) assert.ok(html.includes(`<tr class="grp"><td colspan="3">${grp}</td></tr>`), `${label} ${grp}`);
  }
  assert.match(home, /class="mq-band"/);
  assert.match(home, /class="mq-track"/);
  assert.equal((home.match(/class="mq-group"/g) || []).length, 2);
  for (const name of ["Claude", "ChatGPT", "Cursor", "VS Code \/ GitHub Copilot", "Windsurf", "Codex", "Gemini CLI", "Cline", "Zed", "LM Studio"]) {
    assert.ok(home.includes(`<span>${name}</span>`), name);
  }
  const svgs = home.match(/<svg aria-hidden="true"[^>]*>/g) || [];
  assert.equal(svgs.length, 40);
  for (const tag of svgs) assert.match(tag, /fill="#ffffff"/);
  const css = readFileSync(new URL("../hub.css", import.meta.url), "utf8");
  assert.match(css, /@keyframes mq-scroll \{ from \{ transform: translate3d\(0, 0, 0\); \} to \{ transform: translate3d\(-50%, 0, 0\); \} \}/);
  assert.match(css, /animation: mq-scroll 60s linear infinite/);
  assert.doesNotMatch(css, /mq-[^{]*:hover[^{]*\{[^}]*animation-play-state/);
});

test("no #metrics links remain anywhere", async () => {
  const { readdirSync, statSync } = await import("node:fs");
  const root = new URL("../", import.meta.url);
  const walk = (dir) => readdirSync(dir).flatMap((name) => {
    if ([".git", "node_modules", ".netlify"].includes(name)) return [];
    const full = new URL(name, dir);
    return statSync(full).isDirectory() ? walk(new URL(name + "/", dir)) : [full];
  });
  for (const f of walk(root)) {
    if (f.pathname.includes("/tests/")) continue;
    assert.doesNotMatch(readFileSync(f, "utf8"), /#metrics|By the numbers/, f.pathname);
  }
});

test("Pro copy describes quiet, zero-token, opt-in upgrades", () => {
  const files = ["index.html", "pro/index.html", "more-mcps/index.html", "llms.txt"];
  for (const f of files) {
    const text = readFileSync(new URL("../" + f, import.meta.url), "utf8");
    assert.doesNotMatch(text, /Discord DM/i, f);
    assert.match(text, /zero-token/i, f);
    assert.match(text, /sorted/i, f);
    assert.match(text, /signed in/i, f);
  }
  for (const f of ["index.html", "pro/index.html"]) {
    const html = readFileSync(new URL("../" + f, import.meta.url), "utf8");
    for (const row of ["Live auto-syncing calendar", "Auto-sorted local course files", "Stay signed in and keep your MCP configured", "Opt-in-only reminders (off by default)", "Instant Pro license key after Stripe checkout"]) {
      assert.ok(html.includes(row), `${f} missing ${row}`);
    }
    assert.doesNotMatch(html, /Automated deadline notifications/, f);
    assert.doesNotMatch(html, /Cloud relay/, f);
  }
});

// ---------- Cloudflare Pages ----------

const cf = {
  status: await import("../functions/api/pro-status.js"),
  checkout: await import("../functions/api/checkout.js"),
  license: await import("../functions/api/license.js"),
  activate: await import("../functions/pro/activate.js"),
  manage: await import("../functions/api/manage.js"),
  event: await import("../functions/api/event.js"),
  setup: await import("../functions/pro/setup.cmd.js"),
};

const CF_ENV = {
  STRIPE_SECRET_KEY: "sk_test_cf",
  LICENSE_SECRET: "cloudflare-secret-cloudflare-secret-0123",
  PUBLIC_URL: "https://student-mcp.pages.dev",
};

const cfCall = (mod, path, { method = "GET", body, env = CF_ENV } = {}) =>
  mod.onRequest({
    request: new Request(`https://student-mcp.pages.dev${path}`, {
      method,
      headers: body ? { "content-type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    }),
    env,
    params: {},
  });

async function withoutProcessEnv(fn) {
  const saved = { STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY, LICENSE_SECRET: process.env.LICENSE_SECRET, PUBLIC_URL: process.env.PUBLIC_URL };
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.LICENSE_SECRET;
  delete process.env.PUBLIC_URL;
  try { return await fn(); } finally {
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
    lib.useEnv(undefined);
  }
}

test("Cloudflare Pages Functions read Stripe settings from context.env", async () => {
  await withoutProcessEnv(async () => {
    const status = await (await cfCall(cf.status, "/api/pro-status")).json();
    assert.equal(status.checkoutEnabled, true);
    assert.equal(status.mode, "checkout");

    stripe.responses["POST checkout/sessions"] = [200, { url: "https://checkout.stripe.com/c/pay/cs_cf" }];
    const res = await cfCall(cf.checkout, "/api/checkout", { method: "POST", body: { plan: "semester" } });
    assert.equal(res.status, 303);
    assert.equal(res.headers.get("location"), "https://checkout.stripe.com/c/pay/cs_cf");
    const call = stripe.calls.at(-1);
    assert.equal(call.headers.authorization, "Bearer sk_test_cf");
    assert.equal(new URLSearchParams(call.body).get("success_url"), "https://student-mcp.pages.dev/pro/activate?session_id={CHECKOUT_SESSION_ID}");

    const none = await (await cfCall(cf.status, "/api/pro-status", { env: {} })).json();
    assert.equal(none.checkoutEnabled, false);
  });
  // Netlify keeps working from process.env after Cloudflare requests.
  const status = await (await handler(new Request("https://brightspacemcp.com/api/pro-status"))).json();
  assert.equal(status.checkoutEnabled, true);
});

test("Cloudflare Pages Functions sign and check keys with LICENSE_SECRET from context.env", async () => {
  const created = Math.floor(Date.now() / 1000) - 60;
  stripe.responses["GET checkout/sessions/cs_done"] = [200, paidSession("year", created)];
  stripe.responses["GET payment_intents/pi_123?expand[]=latest_charge"] = [200, { latest_charge: { refunded: false, disputed: false } }];
  await withoutProcessEnv(async () => {
    const page = await cfCall(cf.activate, "/pro/activate?session_id=cs_done");
    assert.equal(page.status, 200);
    const html = await page.text();
    lib.useEnv(CF_ENV);
    const key = licenseKeyForSession("cs_done");
    assert.ok(html.includes(key));
    const check = await (await cfCall(cf.license, "/api/license", { method: "POST", body: { key } })).json();
    assert.equal(check.active, true);
    assert.equal(check.plan, "year");
    // A key signed with a different secret is rejected.
    lib.useEnv({ LICENSE_SECRET: "another-secret-another-secret-another-0123" });
    const other = licenseKeyForSession("cs_done");
    const bad = await (await cfCall(cf.license, "/api/license", { method: "POST", body: { key: other } })).json();
    assert.equal(bad.active, false);
  });
});

test("Cloudflare Pages Functions keep the Netlify method rules", async () => {
  assert.equal((await cfCall(cf.checkout, "/api/checkout")).status, 405);
  assert.equal((await cfCall(cf.license, "/api/license")).status, 405);
  assert.equal((await cfCall(cf.manage, "/api/manage")).status, 405);
  assert.equal((await cfCall(cf.event, "/api/event", { method: "GET" })).status, 204);
  assert.equal((await cfCall(cf.activate, "/pro/activate", { method: "POST" })).status, 405);
  assert.equal((await cfCall(cf.activate, "/pro/activate")).status, 400);
  assert.equal((await cfCall(cf.setup, "/pro/setup.cmd")).status, 404);
});

test("/pro/activate shows copyable install and activation commands, and the Pro package is hosted", async () => {
  const { existsSync, statSync } = await import("node:fs");
  const created = Math.floor(Date.now() / 1000) - 60;
  stripe.responses["GET checkout/sessions/cs_done"] = [200, paidSession("semester", created)];
  const key = licenseKeyForSession("cs_done");
  for (const res of [
    await handler(new Request("https://brightspacemcp.com/pro/activate?session_id=cs_done")),
    await cfCall(cf.activate, "/pro/activate?session_id=cs_done"),
  ]) {
    assert.equal(res.status, 200);
    const html = await res.text();
    const origin = res === undefined ? "" : (html.includes("https://student-mcp.pages.dev/pro/") ? "https://student-mcp.pages.dev" : "https://brightspacemcp.com");
    const activate = `npx -y ${origin}/pro/brightspace-mcp-pro.tgz pro activate ${key}`;
    const sync = `npx -y ${origin}/pro/brightspace-mcp-pro.tgz pro sync-files --enable`;
    assert.ok(html.includes(activate), `missing activate command for ${origin}`);
    assert.ok(html.includes(sync), `missing sync command for ${origin}`);
    assert.ok(html.includes(`data-copy="${key}"`), "key copy button");
    assert.ok(html.includes(`data-copy="${activate}"`), "activate copy button");
    assert.ok(html.includes(`data-copy="${sync}"`), "sync copy button");
    assert.ok(html.includes('href="/pro/brightspace-mcp-pro.tgz"'));
    assert.match(html, /class="panel setup-steps"/);
    assert.match(html, /<header class="nav">/);
  }
  const tgz = new URL("../pro/brightspace-mcp-pro.tgz", import.meta.url);
  assert.ok(existsSync(tgz), "pro/brightspace-mcp-pro.tgz missing");
  const size = statSync(tgz).size;
  assert.ok(size > 10_000 && size < 2 * 1024 * 1024, `tgz size ${size}`);
});

test("security headers file and Cloudflare Pages config are in place", () => {
  const headers = readFileSync(new URL("../_headers", import.meta.url), "utf8");
  for (const h of ["X-Frame-Options: DENY", "X-Content-Type-Options: nosniff", "Referrer-Policy: strict-origin-when-cross-origin", "Permissions-Policy: camera=(), microphone=(), geolocation=()"]) {
    assert.ok(headers.includes(h), h);
  }
  const wrangler = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  assert.match(wrangler, /pages_build_output_dir = "dist"/);
  assert.match(wrangler, /compatibility_flags = \["nodejs_compat"\]/);
  assert.ok(readFileSync(new URL("../netlify.toml", import.meta.url), "utf8").includes('publish = "."'));
});

// ---- Contact form and Pro waitlist on Cloudflare Pages (no Netlify Forms) ----
const contactFn = await import("../functions/api/contact.js");

function contactPost(fields, { json = false, env = {} } = {}) {
  const headers = json
    ? { "content-type": "application/json", accept: "application/json" }
    : { "content-type": "application/x-www-form-urlencoded", accept: "text/html" };
  return contactFn.onRequest({
    env,
    request: new Request("https://student-mcp-hub.pages.dev/api/contact", {
      method: "POST",
      headers,
      body: json ? JSON.stringify(fields) : new URLSearchParams(fields).toString(),
    }),
  });
}

test("no page still relies on Netlify Forms", async () => {
  const { readdirSync, statSync } = await import("node:fs");
  const walk = (dir) => readdirSync(dir).flatMap((n) => {
    if ([".git", "node_modules"].includes(n)) return [];
    const isDir = statSync(new URL(n, dir)).isDirectory();
    const u = new URL(n + (isDir ? "/" : ""), dir);
    return isDir ? walk(u) : /\.html$/.test(n) ? [u] : [];
  });
  for (const f of walk(root)) assert.doesNotMatch(readFileSync(f, "utf8"), /data-netlify|netlify-honeypot/, f.pathname);
});

test("contact form without a webhook says it was not sent and offers a GitHub fallback", async () => {
  const res = await contactPost({ form: "contact", email: "sam@example.com", topic: "Bug or question", message: "Setup <fails> on Windows" });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/html/);
  const html = await res.text();
  assert.match(html, /Not sent/);
  assert.doesNotMatch(html, /Message <em>sent/);
  assert.match(html, /github\.com\/AnonymousOnyx22\/student-mcp-site\/issues\/new\?/);
  assert.match(html, /Setup &lt;fails&gt; on Windows/);
  assert.doesNotMatch(html, /Setup <fails>/);
  assert.match(html, /href="\/hub\.css"/);
  assert.match(html, /<body class="hub">/);
});

test("waitlist without a webhook is not told it joined the list", async () => {
  const res = await contactPost({ form: "pro-waitlist", email: "sam@example.com", lms: "Canvas", plan: "year" });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Not on the list/);
  assert.match(html, /Canvas/);
});

test("contact form forwards to CONTACT_WEBHOOK_URL and redirects to the thank-you page", async () => {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), body: JSON.parse(init.body) }); return new Response("ok", { status: 200 }); };
  try {
    const res = await contactPost({ form: "contact", email: "sam@example.com", topic: "Pro pass or payment", message: "Where is my key?" }, { env: { CONTACT_WEBHOOK_URL: "https://hooks.example.com/contact" } });
    assert.equal(res.status, 303);
    assert.equal(new URL(res.headers.get("location")).pathname, "/contact/sent/");
    const wl = await contactPost({ form: "pro-waitlist", email: "lee@example.com", lms: "Moodle", plan: "semester" }, { env: { CONTACT_WEBHOOK_URL: "https://hooks.example.com/contact" } });
    assert.equal(wl.status, 303);
    assert.equal(new URL(wl.headers.get("location")).pathname, "/pro/thanks/");
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "https://hooks.example.com/contact");
  assert.deepEqual([calls[0].body.form, calls[0].body.email, calls[0].body.topic, calls[0].body.message], ["contact", "sam@example.com", "Pro pass or payment", "Where is my key?"]);
  assert.deepEqual([calls[1].body.form, calls[1].body.lms, calls[1].body.plan], ["pro-waitlist", "Moodle", "semester"]);
});

test("a failing webhook never claims the message was sent", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("nope", { status: 500 });
  try {
    const res = await contactPost({ form: "contact", email: "sam@example.com", message: "Hello" }, { env: { CONTACT_WEBHOOK_URL: "https://hooks.example.com/contact" } });
    assert.equal(res.status, 502);
    assert.match(await res.text(), /Not sent/);
    const j = await contactPost({ form: "contact", email: "sam@example.com", message: "Hello" }, { json: true, env: { CONTACT_WEBHOOK_URL: "https://hooks.example.com/contact" } });
    assert.equal(j.status, 502);
    assert.equal((await j.json()).delivered, false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("contact form validates email and message", async () => {
  for (const fields of [
    { form: "contact", email: "", message: "Hi" },
    { form: "contact", email: "not-an-email", message: "Hi" },
    { form: "contact", email: "sam@example.com", message: "   " },
    { form: "contact", email: "sam@example.com", message: "x".repeat(5001) },
  ]) {
    const res = await contactPost(fields, { json: true });
    assert.equal(res.status, 400, JSON.stringify(fields).slice(0, 80));
    assert.equal((await res.json()).ok, false);
  }
  const html = await contactPost({ form: "contact", email: "bad", message: "Hi" });
  assert.equal(html.status, 400);
  assert.match(await html.text(), /href="\/contact\/"/);
});

test("honeypot submissions are not forwarded, and JSON clients get delivered:false without a webhook", async () => {
  const realFetch = globalThis.fetch;
  let called = 0;
  globalThis.fetch = async () => { called++; return new Response("ok"); };
  try {
    const bot = await contactPost({ form: "contact", email: "bot@example.com", message: "spam", company: "Acme" }, { env: { CONTACT_WEBHOOK_URL: "https://hooks.example.com/contact" } });
    assert.equal(bot.status, 303);
    assert.equal(called, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
  const j = await contactPost({ form: "contact", email: "sam@example.com", message: "Hello" }, { json: true });
  assert.equal(j.status, 200);
  const body = await j.json();
  assert.equal(body.delivered, false);
  assert.match(body.fallback.issue, /issues\/new/);
});

test("GET /api/contact goes to /contact/ and other methods are rejected", async () => {
  const get = await contactFn.onRequest({ env: {}, request: new Request("https://student-mcp-hub.pages.dev/api/contact") });
  assert.equal(get.status, 303);
  assert.equal(new URL(get.headers.get("location")).pathname, "/contact/");
  const put = await contactFn.onRequest({ env: {}, request: new Request("https://student-mcp-hub.pages.dev/api/contact", { method: "PUT" }) });
  assert.equal(put.status, 405);
});

test("the hosted Pro package includes the multi-LMS adapters", async () => {
  const { execFileSync } = await import("node:child_process");
  const list = execFileSync("tar", ["tzf", (await import("node:url")).fileURLToPath(new URL("pro/brightspace-mcp-pro.tgz", root))], { encoding: "utf8" });
  assert.match(list, /package\/build\/pro\/lms-adapters\.js/);
  const { statSync } = await import("node:fs");
  assert.ok(statSync(new URL("pro/brightspace-mcp-pro.tgz", root)).size < 2 * 1024 * 1024);
});

// ---- One-time pass promotion, and the removed email list / key lookup sections ----
const ALL_PAGES = [...KEPT_PAGES];

test("the email signup and Already have a key sections are gone from every page", async () => {
  const { readdirSync, statSync } = await import("node:fs");
  const walk = (dir) => readdirSync(dir).flatMap((n) => {
    if ([".git", "node_modules", ".netlify", ".wrangler", "dist"].includes(n)) return [];
    const u = new URL(n, dir);
    return statSync(u).isDirectory() ? walk(new URL(n + "/", dir)) : /\.(html|js|mjs|txt|xml|md)$/.test(n) ? [u] : [];
  });
  for (const f of walk(root)) {
    if (f.pathname.includes("/tests/")) continue;
    const text = readFileSync(f, "utf8");
    assert.doesNotMatch(text, /#waitlist|Get Pro (news )?by email|Already have a key|id="manage"|data-waitlist-cta/i, f.pathname);
    if (f.pathname.endsWith(".html")) assert.doesNotMatch(text, /early-access list|Get early access/i, f.pathname);
  }
  const pro = readFileSync(new URL("pro/index.html", root), "utf8");
  assert.doesNotMatch(pro, /pro-waitlist|\/api\/manage|id="waitlist"/);
  const contact = readFileSync(new URL("contact/index.html", root), "utf8");
  assert.match(contact, /<form name="contact" method="POST" action="\/api\/contact"/);
});

test("every page advertises the one-time passes in the top bar and footer", () => {
  for (const f of ALL_PAGES) {
    const html = readFileSync(new URL(f, root), "utf8");
    assert.match(html, /<div class="pass-bar">[\s\S]*\$4 CAD Semester Pass[\s\S]*\$9 CAD Full-Year Pass[\s\S]*One-time payment, no subscription[\s\S]*href="\/pro\/#passes"/, f);
    assert.doesNotMatch(html, /pass-cta/, f);
    assert.match(html, /<p class="foot-pass">[\s\S]*\$4 CAD Semester Pass[\s\S]*\$9 CAD Full-Year Pass[\s\S]*No subscription, no auto-renewal/, f);
  }
});

test("home, Pro and more-mcps pages lead with the one-time passes", () => {
  const home = readFileSync(new URL("index.html", root), "utf8");
  assert.doesNotMatch(home, /hero-pass|id="one-time-passes"/, "home shows the prices once, in the pricing section");
  assert.match(home, /<form method="POST" action="\/api\/checkout"><input type="hidden" name="plan" value="semester">/);
  assert.match(home, /<form method="POST" action="\/api\/checkout"><input type="hidden" name="plan" value="year">/);

  const pro = readFileSync(new URL("pro/index.html", root), "utf8");
  assert.ok(pro.indexOf('id="passes"') < pro.indexOf('id="compare-plans"'), "passes lead the Pro page");
  assert.ok(pro.indexOf('id="passes"') < pro.indexOf('id="features"'), "passes come before features");
  assert.equal((pro.match(/One-time payment · No subscription<\/span>/g) || []).length >= 2, true);
  assert.doesNotMatch(pro, /data-checkout hidden/);
  assert.match(pro, /id="checkout-unavailable" hidden/);

  const more = readFileSync(new URL("more-mcps/index.html", root), "utf8");
  assert.match(more, /<section id="pro-callout" class="pass-banner"/);
  assert.ok(more.indexOf('id="pro-callout"') < more.indexOf('id="school"'), "more-mcps callout comes before the tool list");
  assert.match(more, /\$4 CAD/);
  assert.match(more, /\$9 CAD/);

  for (const html of [home, pro, more]) {
    assert.doesNotMatch(html, /Three steps, then you just ask|By the numbers|Study tools \(no school login\)/);
  }
});

test("the headline ends in place, and old brightspacemcp.com pages redirect", () => {
  const css = readFileSync(new URL("hub.css", root), "utf8");
  assert.match(css, /\.hm-loaded h1\.hm-enter \{[^}]*transform: none/);
  const redirects = readFileSync(new URL("_redirects", root), "utf8");
  for (const p of ["/chatgpt/*", "/claude/*", "/compare/*", "/install/*", "/schools/*"]) assert.ok(redirects.includes(p), p);
});
