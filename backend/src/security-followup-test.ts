import { createHmac } from "node:crypto";
import { app } from "./server.js";
import { fetchPublicPinned } from "./outbound-security.js";
const server = app.listen(0);
const addr = server.address() as { port: number };
const base = `http://127.0.0.1:${addr.port}`;
let pass = 0; const fails: string[] = [];
const check = (label: string, cond: boolean, detail?: unknown) => { if (cond) pass++; else fails.push(`${label}: ${detail}`); };
async function req(path: string, opts: RequestInit = {}) {
  const r = await fetch(base + path, { ...opts, headers: { "content-type": "application/json", ...(opts.headers || {}) } });
  const json = await r.json().catch(() => ({})) as any;
  return { r, json };
}
try {
  // plugin scope
  const plugin = await req("/api/auth/login", { method: "POST", body: JSON.stringify({ email: "admin@service-crm.com", password: "anywhere123", client: "plugin" }) });
  check("plugin login", plugin.r.status === 200 && !!plugin.json.token, plugin.r.status);
  const claims = JSON.parse(Buffer.from(plugin.json.token.split(".")[1], "base64url").toString());
  check("plugin scope claim", claims.scope === "plugin", claims.scope);
  const me = await req("/api/auth/me", { headers: { authorization: `Bearer ${plugin.json.token}` } });
  check("plugin me allowed", me.r.status === 200, me.r.status);
  const exch = await req("/api/exchange/endpoints", { headers: { authorization: `Bearer ${plugin.json.token}` } });
  check("plugin exchange denied 403", exch.r.status === 403, exch.r.status);
  const iam = await req("/api/v1/members", { headers: { authorization: `Bearer ${plugin.json.token}` } });
  check("plugin iam denied 403", iam.r.status === 403, iam.r.status);

  // login lockout across identifiers: shirley email/username/name variants
  // seed user shirley: email shirley@service-crm.com, name Shirley
  for (const id of ["shirley@service-crm.com", "Shirley", "shirley@service-crm.com", "Shirley", "shirley@service-crm.com"]) {
    await req("/api/auth/login", { method: "POST", body: JSON.stringify({ email: id, password: "wrong-password" }) });
  }
  const locked = await req("/api/auth/login", { method: "POST", body: JSON.stringify({ email: "Shirley", password: "anywhere123" }) });
  check("lockout across identifiers 429", locked.r.status === 429, locked.r.status);

  // independent site order-sync HMAC (web cookie login as admin)
  const web = await req("/api/auth/login", { method: "POST", body: JSON.stringify({ email: "admin@service-crm.com", password: "anywhere123" }) });
  const cookies = web.r.headers.getSetCookie().map(v => v.split(";")[0]).join("; ");
  const csrf = cookies.split("; ").find(c => c.startsWith("gj_csrf="))?.slice(8) || "";
  const authH = { cookie: cookies, "x-csrf-token": csrf };
  const siteRes = await req("/api/independent-sites", { method: "POST", headers: authH, body: JSON.stringify({ name: "Test Site", slug: "test-site-sec", contactEmail: "a@example.com" }) });
  check("create site", siteRes.r.status === 201, `${siteRes.r.status} ${JSON.stringify(siteRes.json).slice(0,200)}`);
  const site = siteRes.json.site;
  check("site has webhookSecret", !!site?.webhookSecret, "missing");
  // publish site
  const pub = await req(`/api/independent-sites/${site.id}/publish`, { method: "POST", headers: authH, body: "{}" });
  check("publish site", pub.r.status === 200, pub.r.status);
  const order = { siteKey: site.publicKey, externalOrderId: "ORD-1", buyerEmail: "buyer@example.com", amount: 100, currency: "USD" };
  const noSig = await req("/api/public/sites/test-site-sec/order-sync", { method: "POST", body: JSON.stringify(order) });
  check("order-sync no signature 403", noSig.r.status === 403, noSig.r.status);
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = createHmac("sha256", site.webhookSecret).update(`${ts}.${order.externalOrderId}.${order.buyerEmail}.${order.amount}.${order.currency}`).digest("hex");
  const okSig = await req("/api/public/sites/test-site-sec/order-sync", { method: "POST", headers: { "x-site-timestamp": ts, "x-site-signature": sig }, body: JSON.stringify(order) });
  check("order-sync valid HMAC 201", okSig.r.status === 201, `${okSig.r.status} ${JSON.stringify(okSig.json).slice(0,200)}`);

  // uploads subdir blocked
  const sub = await fetch(`${base}/uploads/customer-intake/secret.txt`, { headers: { cookie: cookies } });
  check("uploads subdir 404", sub.status === 404, sub.status);
  const dot = await fetch(`${base}/uploads/.ocr-private/x.png`, { headers: { cookie: cookies } });
  check("uploads dotdir 404", dot.status === 404, dot.status);

  // pinned fetch private reject
  let rejected = false;
  try { await fetchPublicPinned("http://127.0.0.1:9/"); } catch { rejected = true; }
  check("pinned fetch private rejected", rejected);
  let rejected2 = false;
  try { await fetchPublicPinned("http://localhost:9/"); } catch { rejected2 = true; }
  check("pinned fetch localhost rejected", rejected2);
} finally { server.close(); }
console.log(`followup test: pass=${pass} fails=${JSON.stringify(fails)}`);
if (fails.length) process.exitCode = 1;
