import { app } from "./server.js";

// ---------------------------------------------------------------------------
// 登录令牌时长自测：插件 7 天、网页默认 8 小时、网页 remember=true 时 30 天。
//
// 背景：WhatsApp 扩展 / 本机插件控制台长期挂在浏览器里，它拿的是 CRM 的 Bearer；
// 网页端「记住我 30 天」以前只是摆设（勾选状态没接后端），2026-12-11 做成真的。
//
// 纪律：断言的是**实际 HTTP 响应**（响应体里的 JWT、Set-Cookie 头、以及这枚令牌能不能用），
//       不是内部函数 —— 否则「路由没接上 client 字段」也会全绿。
// ---------------------------------------------------------------------------

const server = app.listen(0);
const address = server.address();
if (!address || typeof address === "string") throw new Error("Cannot start auth plugin-token test server");
const baseUrl = `http://127.0.0.1:${address.port}`;

let passed = 0;
const failures: string[] = [];

function check(label: string, condition: boolean, detail?: unknown) {
  if (condition) {
    passed += 1;
    return;
  }
  failures.push(
    `${label}${detail === undefined ? "" : ` → ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`
  );
}

/** JWT 载荷（只解不验：这里断言的是 issuance，验签由 requireAuth 负责）。 */
function claimsOf(token: string): { iat?: number; exp?: number; sub?: string; ver?: number } {
  const parts = String(token ?? "").split(".");
  if (parts.length !== 3) return {};
  try {
    return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as { iat?: number; exp?: number };
  } catch {
    return {};
  }
}

function ttlSeconds(token: string): number {
  const claims = claimsOf(token);
  if (!Number.isFinite(claims.iat) || !Number.isFinite(claims.exp)) return 0;
  return Number(claims.exp) - Number(claims.iat);
}

async function login(body: Record<string, unknown>) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  const payload = (await response.json().catch(() => ({}))) as { token?: string; user?: { id?: string } };
  const setCookies = response.headers.getSetCookie();
  // 网页端令牌只在 HttpOnly cookie 里（不回 JSON body），插件端才在 body 里。
  const sessionCookie = setCookies.find((value) => value.startsWith("gj_session=")) ?? "";
  const cookieToken = sessionCookie ? decodeURIComponent(sessionCookie.split(";")[0].slice("gj_session=".length)) : "";
  const maxAgeOf = (name: string) => {
    const raw = setCookies.find((value) => value.startsWith(`${name}=`)) ?? "";
    const match = raw.match(/Max-Age=(\d+)/i);
    return match ? Number(match[1]) : 0;
  };
  return {
    status: response.status,
    token: String(payload.token ?? cookieToken),
    bodyToken: String(payload.token ?? ""),
    user: payload.user,
    cookies: setCookies.map((value) => value.split(";")[0]).join("; "),
    sessionMaxAge: maxAgeOf("gj_session"),
    csrfMaxAge: maxAgeOf("gj_csrf")
  };
}

const EIGHT_HOURS = 8 * 60 * 60;
const THIRTY_DAYS = 30 * 24 * 60 * 60;
const SEVEN_DAYS = 7 * 24 * 60 * 60;

try {
  /* ---------- 1. 网页端登录：仍是 8 小时，且照常下发会话 cookie ---------- */
  const web = await login({ email: "admin@service-crm.com", password: "anywhere123" });
  check("网页端登录成功", web.status === 200 && Boolean(web.token), `${web.status}`);
  check("网页端令牌 TTL = 8 小时", ttlSeconds(web.token) === EIGHT_HOURS, ttlSeconds(web.token));
  check("网页端照常写 gj_session cookie", web.cookies.includes("gj_session="), web.cookies);
  check("网页端 session cookie Max-Age = 8 小时", web.sessionMaxAge === EIGHT_HOURS, web.sessionMaxAge);
  check("网页端 csrf cookie Max-Age = 8 小时", web.csrfMaxAge === EIGHT_HOURS, web.csrfMaxAge);
  check("网页端令牌不回 JSON body", web.bodyToken === "", web.bodyToken ? "present" : "absent");

  /* ---------- 1b. 网页端 remember=true：JWT 与两个 cookie 同为 30 天 ---------- */
  const remembered = await login({ email: "admin@service-crm.com", password: "anywhere123", remember: true });
  check("remember 登录成功", remembered.status === 200 && Boolean(remembered.token), `${remembered.status}`);
  check("remember 令牌 TTL = 30 天", ttlSeconds(remembered.token) === THIRTY_DAYS, ttlSeconds(remembered.token));
  check("remember session cookie Max-Age = 30 天", remembered.sessionMaxAge === THIRTY_DAYS, remembered.sessionMaxAge);
  check("remember csrf cookie Max-Age = 30 天", remembered.csrfMaxAge === THIRTY_DAYS, remembered.csrfMaxAge);
  check("remember 令牌不回 JSON body", remembered.bodyToken === "", remembered.bodyToken ? "present" : "absent");
  const notRemembered = await login({ email: "admin@service-crm.com", password: "anywhere123", remember: false });
  check("remember=false 令牌 TTL = 8 小时", ttlSeconds(notRemembered.token) === EIGHT_HOURS, ttlSeconds(notRemembered.token));
  check("remember=false session cookie Max-Age = 8 小时", notRemembered.sessionMaxAge === EIGHT_HOURS, notRemembered.sessionMaxAge);
  check("remember=false csrf cookie Max-Age = 8 小时", notRemembered.csrfMaxAge === EIGHT_HOURS, notRemembered.csrfMaxAge);

  /* ---------- 2. 插件登录：7 天，且不写 cookie（remember 对插件无作用） ---------- */
  const plugin = await login({ email: "admin@service-crm.com", password: "anywhere123", client: "plugin", remember: true });
  check("插件登录成功", plugin.status === 200 && Boolean(plugin.token), `${plugin.status}`);
  check("插件令牌 TTL = 7 天（remember 不影响插件）", ttlSeconds(plugin.token) === SEVEN_DAYS, ttlSeconds(plugin.token));
  check("插件令牌仍绑定同一个用户", claimsOf(plugin.token).sub === claimsOf(web.token).sub, {
    plugin: claimsOf(plugin.token).sub,
    web: claimsOf(web.token).sub
  });
  // 不种 cookie 不是省事，是有意的：跨源 cookie 对扩展毫无用处，
  // 种下去只会让「网页登录态」和「插件登录态」共用一个 8 小时的开关。
  check("插件登录不写会话 cookie", !plugin.cookies.includes("gj_session="), plugin.cookies);

  /* ---------- 3. 这枚长令牌真的能用（不是只有 exp 对、验签却过不去） ---------- */
  const me = await fetch(`${baseUrl}/api/auth/me`, { headers: { authorization: `Bearer ${plugin.token}` } });
  const meBody = (await me.json().catch(() => ({}))) as { user?: { id?: string } };
  check("插件长令牌能通过 requireAuth", me.status === 200, `${me.status}`);
  check("取回的就是登录者本人", meBody.user?.id === plugin.user?.id, { me: meBody.user?.id, login: plugin.user?.id });

  /* ---------- 4. 显式 web / 未知取值 ---------- */
  const explicitWeb = await login({ email: "admin@service-crm.com", password: "anywhere123", client: "web" });
  check("显式 client=web 仍是 8 小时", ttlSeconds(explicitWeb.token) === EIGHT_HOURS, ttlSeconds(explicitWeb.token));
  const bogus = await login({ email: "admin@service-crm.com", password: "anywhere123", client: "plugin-longer" });
  check("非法 client 取值被拒（不允许客户端自选任意时长）", bogus.status === 400, `${bogus.status}`);

  /* ---------- 5. 密码错时不该因为 client 字段就绕过校验 ---------- */
  const wrong = await login({ email: "admin@service-crm.com", password: "definitely-wrong", client: "plugin" });
  check("插件登录也要验密码", wrong.status === 401 && !wrong.token, `${wrong.status}`);
} finally {
  server.close();
}

console.log(`\n登录令牌时长自测：通过 ${passed} 项${failures.length ? `，失败 ${failures.length} 项` : ""}`);
if (failures.length) {
  for (const failure of failures) console.error(`  ✗ ${failure}`);
  process.exitCode = 1;
}
