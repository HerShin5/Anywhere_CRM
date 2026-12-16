/**
 * 登录、MFA、个人资料、改密、主题路由。
 *
 * 由 server.ts 拆分而来：代码逐字迁移，注册顺序与拆分前一致。
 * 共享逻辑与全局中间件在 ../server-core.ts。
 */
import type { Express } from "express";
import { type Response } from "express";
import QRCode from "qrcode";
import { z } from "zod";
import { AUTH_COOKIE_NAME, createCsrfToken, CSRF_COOKIE_NAME, csrfCookieOptions, dummyPasswordCheck, hashPassword, PLUGIN_TOKEN_TTL_SECONDS, publicUser, REMEMBER_TOKEN_TTL_SECONDS, requireAuth, sessionCookieOptions, signMfaSetupToken, signPluginToken, signToken, strongPasswordSchema, userExpired, verifyMfaSetupToken, verifyPassword } from "../auth.js";
import { type SessionUser } from "../types.js";
import { getStore } from "../store.js";
import { accountUser, asyncRoute, loginLimiter } from "../server-core.js";
import { isPlatformOperatorNotFound, mfaEnforced } from "../iam/platform-mfa.js";
import { appendAuditLog } from "../audit-log.js";

const loginSchema = z.object({
  // 登录标识：邮箱或用户名（二开改动 2026-12-06：放宽 .email() 校验，允许用户名登录）。
  // 仍用 email 字段名，保持插件/旧前端/自测的兼容；值可以是邮箱或用户名。
  email: z.string().trim().min(1).max(180).transform((value) => value.toLowerCase()),
  password: z.string().min(1).max(128),
  /**
   * 谁在登录。`plugin` = WhatsApp 扩展 / 本机插件控制台（跨源、无 cookie、只读 body 里的 token）。
   * 不传或传 `web` = 网页端，默认 8 小时；勾选 remember 时 30 天。
   */
  client: z.enum(["web", "plugin"]).optional(),
  /** 网页端「记住我 30 天」；旧客户端不传 = false。插件客户端忽略此字段。 */
  remember: z.boolean().optional().default(false)
});

function sendLoginSession(res: Response, sessionUser: SessionUser, mfaVerified = false, options: { client?: "web" | "plugin"; remember?: boolean } = {}) {
  const pluginClient = options.client === "plugin";
  // 网页端 remember=true 时 JWT 与两个 cookie 必须同为 30 天，
  // 否则 csrf cookie 8 小时先过期，写操作会被 CSRF 校验拦下。
  const webTtlSeconds = options.remember ? REMEMBER_TOKEN_TTL_SECONDS : undefined;
  const token = pluginClient
    ? signToken(sessionUser, { mfaVerified, ttlSeconds: PLUGIN_TOKEN_TTL_SECONDS, scope: "plugin" })
    : signToken(sessionUser, { mfaVerified, ttlSeconds: webTtlSeconds });
  res.setHeader("Cache-Control", "no-store");
  if (pluginClient) {
    // 不种 cookie：扩展从 web.whatsapp.com 调 CRM，跨源 cookie 本来也带不过去、拿不到，
    // 种下去只会让「网页登录态」和「插件登录态」隐式共用一个 8 小时的开关。
    // pluginToken 是给 WhatsApp 插件服务的专用令牌（独立密钥、aud=whatsapp-plugin）：
    // 扩展直连插件时用它；token 仍是调 CRM API 的作用域受限令牌。两者不能互换使用。
    // 财务角色无 WhatsApp 权限，不发 pluginToken。
    const pluginToken = sessionUser.role === "finance"
      ? undefined
      : signPluginToken(sessionUser, PLUGIN_TOKEN_TTL_SECONDS);
    res.json({ token, pluginToken, user: sessionUser, client: "plugin" });
    return;
  }
  const csrfToken = createCsrfToken();
  res.cookie(AUTH_COOKIE_NAME, token, sessionCookieOptions(webTtlSeconds));
  res.cookie(CSRF_COOKIE_NAME, csrfToken, csrfCookieOptions(webTtlSeconds));
  // P2-3 FIX (2026-12-06): Do not return token in JSON body for web login.
  // Previously, token was returned in both cookie AND JSON body, exposing it
  // to XSS attacks and log leakage. Now web login only uses HttpOnly cookie.
  // Plugin clients still need token in JSON (cross-origin, no cookies).
  res.json({ csrfToken, user: sessionUser });
}

function mfaSetupActor(token: string) {
  const claims = verifyMfaSetupToken(token);
  if (!claims) return null;
  const user = getStore().users.find((item) => item.id === claims.userId && item.status === "active" && Number(item.authVersion || 1) === claims.authVersion);
  return user ? publicUser(user) : null;
}

// P3-10d FIX (2026-12-06): Per-account login lockout (in-memory; a process restart
// clears locks). The IP-based loginLimiter alone cannot stop distributed brute
// force: an attacker can rotate IPs and keep guessing one account forever. After
// 5 failed attempts against one email, that email is locked for 15 minutes.
// Tracked by normalized email for every attempt, including unknown emails, so
// the lock check itself does not reveal whether an account exists.
const MAX_LOGIN_FAILURES = 5;
const LOGIN_LOCKOUT_MS = 15 * 60 * 1000;
const loginFailures = new Map<string, { count: number; lockedUntil: number }>();
/** 并发预占：密码校验是 await，并行请求会在锁定生效前全部通过查锁；校验前先占名额。 */
const loginPending = new Map<string, number>();

function recordLoginFailure(email: string) {
  const entry = loginFailures.get(email) || { count: 0, lockedUntil: 0 };
  entry.count += 1;
  if (entry.count >= MAX_LOGIN_FAILURES) entry.lockedUntil = Date.now() + LOGIN_LOCKOUT_MS;
  loginFailures.set(email, entry);
  // Bound memory against attacker-controlled email enumeration: sweep expired locks.
  if (loginFailures.size > 10_000) {
    const now = Date.now();
    for (const [key, value] of loginFailures) {
      if (value.lockedUntil <= now && value.count < MAX_LOGIN_FAILURES) loginFailures.delete(key);
    }
  }
}

export function registerAuthRoutes(app: Express) {
  // 二开改动 2026-12-07：不允许外部注册。CRM 没有公开注册入口，任何注册请求一律拒绝；
  // 新账号只能由 super_admin / admin / 销售主管通过成员管理内部添加。
  app.post("/api/auth/register", (_req, res) => {
    res.status(403).json({ message: "不允许外部注册，请联系管理员内部开通账号" });
  });
  app.post("/api/auth/login", loginLimiter, asyncRoute(async (req, res) => {
    const body = loginSchema.parse(req.body);
    const store = getStore();
    // 二开改动 2026-12-06/07：登录标识可以是邮箱、用户名（username 列）或姓名（name）。
    // 先按邮箱查，再按独立用户名字段查，最后按姓名查。
    const user = store.users.find((item) => item.email.toLowerCase() === body.email && item.status === "active")
      ?? store.users.find((item) => (item.username || "").toLowerCase() === body.email && item.status === "active")
      // 姓名比较时去掉末尾的句号/空格：种子账号名字是 "An925200."，用户输 "An925200" 也要能登。
      ?? store.users.find((item) => item.name.toLowerCase().replace(/[.。\s]+$/u, "") === body.email && item.status === "active");
    // 锁定计数按账号 id，不按提交的标识字符串：同一账号可用邮箱/用户名/姓名
    // 三种标识登录，按字符串计数等于给攻击者三倍猜测额度。查不到用户时
    // 按标识计数（防枚举爆破），且标识先做与姓名查法一致的归一化。
    const lockKey = user ? `user:${user.id}` : `id:${body.email.replace(/[.。\s]+$/u, "")}`;
    const lock = loginFailures.get(lockKey);
    if ((lock && lock.lockedUntil > Date.now())
      || (lock?.count || 0) + (loginPending.get(lockKey) || 0) >= MAX_LOGIN_FAILURES) {
      res.status(429).json({ message: "账号已锁定，请 15 分钟后再试" });
      return;
    }
    loginPending.set(lockKey, (loginPending.get(lockKey) || 0) + 1);
    // P3-1 FIX (2026-12-06): user-not-found runs a dummy scrypt so the timing
    // matches a real password check — email existence is no longer observable.
    let passwordCheck;
    try {
      passwordCheck = user ? await verifyPassword(user.password, body.password) : await dummyPasswordCheck(body.password);
    } finally {
      const pending = (loginPending.get(lockKey) || 1) - 1;
      if (pending > 0) loginPending.set(lockKey, pending); else loginPending.delete(lockKey);
    }
    if (!user || !passwordCheck.valid) {
      recordLoginFailure(lockKey);
      // 登录失败留痕：只记标识与结果，绝不记密码。查不到账号时
      // teamId 为空，不会出现在任何团队的日志页（防枚举信息泄露）。
      await appendAuditLog(store, {
        level: "warning", category: "auth", action: "login_failed",
        message: user ? `账号 ${user.name} 登录失败（密码不正确）` : "登录失败（账号不存在或已停用）",
        actorId: user?.id || "", actorName: user?.name || body.email, teamId: user?.teamId || ""
      });
      res.status(401).json({ message: "账号或密码错误" });
      return;
    }
    loginFailures.delete(lockKey);
    if (passwordCheck.needsUpgrade) {
      user.password = await hashPassword(body.password);
      user.authVersion = user.authVersion || 1;
      await store.persist();
    }
    if (userExpired(user)) {
      res.status(403).json({ message: "账号已过有效期，请联系管理员续期" });
      return;
    }
    const sessionUser = publicUser(user);
    // MFA 登录闸（大修第2件 B批 + 2026-12-16 补齐）：已绑定（configured）的账号
    // 无论角色、无论强制开关，登录都要过第二步，否则绑定形同虚设——此前闸只
    // 覆盖超管/管理员/主管，销售/财务若有 MFA 登记会被直接放行绕过。
    // 被要求（required：单账号标记或 MFA_REQUIRED_ROLES 名单）但还没绑的，
    // 仅当强制开关 PLATFORM_MFA_ENFORCED=true 时先走绑定；开关默认关，
    // 没人会被突然锁在门外。admin/manager 首次查状态时懒登记开 MFA 通道
    // （见 platform-mfa.ts operator()），不再是「列了角色却绑不了」。
    // 无 MFA 登记的普通账号 status 抛 PLATFORM_OPERATOR_NOT_FOUND，直接放行。
    // 其余异常（DB 故障、运维账号停用等）一律 fail-closed：不发会话，503 让用户重试，
    // 绝不能因为查不到 MFA 状态就把已绑定账号当未绑定放行（审计批次B #4）。
    if (store.platformMfa) {
      let mfa: { required: boolean; configured: boolean } | null = null;
      try {
        mfa = await store.platformMfa.status(sessionUser);
      } catch (error) {
        if (!isPlatformOperatorNotFound(error)) {
          console.error("MFA status check failed during login (fail-closed):", error);
          res.status(503).json({ message: "登录校验暂不可用，请稍后重试" });
          return;
        }
      }
      if (mfa && (mfa.configured || (mfaEnforced() && mfa.required))) {
        if (!mfa.configured) {
          res.status(202).json({ mfaRequired: true, mfaSetupRequired: true, setupToken: signMfaSetupToken(sessionUser) });
          return;
        }
        const challenge = await store.platformMfa.createChallenge(sessionUser);
        res.status(202).json({ mfaRequired: true, challengeId: challenge.challengeId, expiresAt: challenge.expiresAt, email: sessionUser.email, remember: body.remember, client: body.client ?? "web" });
        return;
      }
    }
    await appendAuditLog(store, {
      level: "success", category: "auth", action: "login",
      message: `${sessionUser.name} 登录成功${body.client === "plugin" ? "（插件）" : ""}`,
      actorId: sessionUser.id, actorName: sessionUser.name, teamId: sessionUser.teamId
    });
    sendLoginSession(res, sessionUser, false, { client: body.client, remember: body.remember });
  }));

  app.post("/api/auth/mfa/enroll", loginLimiter, asyncRoute(async (req, res) => {
    const body = z.object({ setupToken: z.string().min(20).max(4000) }).parse(req.body);
    const actor = mfaSetupActor(body.setupToken);
    const service = getStore().platformMfa;
    if (!actor || !service) { res.status(401).json({ message: "MFA 注册凭证无效或已过期" }); return; }
    const enrollment = await service.enroll(actor);
    res.setHeader("Cache-Control", "no-store");
    res.json({ ...enrollment, qrCode: await QRCode.toDataURL(enrollment.otpauthUrl, { margin: 1, width: 220 }) });
  }));

  app.post("/api/auth/mfa/confirm", loginLimiter, asyncRoute(async (req, res) => {
    const body = z.object({ setupToken: z.string().min(20).max(4000), code: z.string().trim().min(6).max(64) }).parse(req.body);
    const actor = mfaSetupActor(body.setupToken);
    const store = getStore();
    const service = store.platformMfa;
    if (!actor || !service) { res.status(401).json({ message: "MFA 注册凭证无效或已过期" }); return; }
    await service.confirmEnrollment(actor, body.code);
    // 绑定成功立即作废此前签发的所有令牌（2026-12-16）：绑定前拿到的会话/
    // 记住我/插件令牌都没过第二步，不 bump authVersion 就能继续绕过 MFA
    // 直到过期。代价是本人也要重新登录一次，前端会引导回登录页。
    const user = store.users.find((item) => item.id === actor.id);
    if (user) {
      user.authVersion = (user.authVersion || 1) + 1;
      await store.persist();
    }
    await appendAuditLog(store, {
      level: "success", category: "auth", action: "mfa_enrolled",
      message: `${actor.name} 绑定两步验证（MFA），旧登录已全部失效`,
      actorId: actor.id, actorName: actor.name, teamId: actor.teamId
    });
    res.json({ configured: true, requiresRelogin: true, message: "MFA 已启用，请重新登录" });
  }));

  app.post("/api/auth/mfa/verify", loginLimiter, asyncRoute(async (req, res) => {
    const body = z.object({ email: z.string().trim().email().max(180).transform((value) => value.toLowerCase()), challengeId: z.string().min(20).max(120), code: z.string().trim().min(6).max(64), remember: z.boolean().optional().default(false), client: z.enum(["web", "plugin"]).optional() }).parse(req.body);
    const user = getStore().users.find((item) => item.email.toLowerCase() === body.email && item.status === "active");
    const service = getStore().platformMfa;
    if (!user || !service) { res.status(401).json({ message: "MFA 登录挑战无效" }); return; }
    // 与密码登录同口径：账号已过期不发会话（此前 verify 漏了这一步）。
    if (userExpired(user)) { res.status(403).json({ message: "账号已过有效期，请联系管理员续期" }); return; }
    const actor = publicUser(user);
    await service.verifyChallenge(actor, body.challengeId, body.code);
    await appendAuditLog(getStore(), {
      level: "success", category: "auth", action: "login_mfa",
      message: `${actor.name} 通过两步验证登录成功${body.client === "plugin" ? "（插件）" : ""}`,
      actorId: actor.id, actorName: actor.name, teamId: actor.teamId
    });
    // 插件客户端完成第二步后拿插件令牌（作用域受限），不再误发网页 cookie
    // 会话——此前绑了 MFA 的账号插件登录走不通。client 由调用方自报无妨：
    // 密码+MFA 都已验过，插件令牌权限只比网页会话小、不比它大。
    sendLoginSession(res, actor, true, { client: body.client, remember: body.remember });
  }));

  // —— MFA 自助管理（大修第2件 B批）：状态 / 绑定入口 / 解绑 ——
  // 只管本人账号；绑定与解绑都要先验当前密码，解绑还要过验证码/恢复码，
  // 被平台要求启用（required）的账号不许自助解绑，防把自己锁死或绕过平台要求。
  app.get("/api/auth/mfa/status", requireAuth, asyncRoute(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const service = getStore().platformMfa;
    const enforced = mfaEnforced();
    if (!service) {
      res.json({ available: false, required: false, configured: false, enforced, reason: "当前部署未启用 MFA 服务（需要 MySQL 持久化）" });
      return;
    }
    try {
      const mfa = await service.status(req.user!);
      res.json({ available: true, required: mfa.required, configured: mfa.configured, enforced, reason: "" });
    } catch (error) {
      if (isPlatformOperatorNotFound(error)) {
        res.json({ available: false, required: false, configured: false, enforced, reason: "当前账号角色没有 MFA 通道（两步验证面向超管/管理员/主管）；如需启用，请管理员调整账号角色" });
        return;
      }
      console.error("MFA status check failed:", error);
      res.status(503).json({ available: false, required: false, configured: false, enforced, reason: "MFA 状态查询暂不可用，请稍后重试", message: "MFA 状态查询暂不可用，请稍后重试" });
    }
  }));

  app.post("/api/auth/mfa/setup", requireAuth, loginLimiter, asyncRoute(async (req, res) => {
    const body = z.object({ password: z.string().min(1).max(200) }).parse(req.body);
    const store = getStore();
    const user = store.users.find((item) => item.id === req.user!.id && item.status === "active");
    if (!user || !(await verifyPassword(user.password, body.password)).valid) {
      res.status(401).json({ message: "当前密码不正确，未开始绑定" });
      return;
    }
    const service = store.platformMfa;
    if (!service) { res.status(503).json({ message: "当前部署未启用 MFA 服务（需要 MySQL 持久化）" }); return; }
    let mfa: { required: boolean; configured: boolean };
    try { mfa = await service.status(req.user!); } catch (error) {
      if (isPlatformOperatorNotFound(error)) {
        res.status(403).json({ message: "当前账号角色没有 MFA 通道（两步验证面向超管/管理员/主管）" });
        return;
      }
      console.error("MFA status check failed during setup:", error);
      res.status(503).json({ message: "MFA 状态查询暂不可用，请稍后重试" });
      return;
    }
    if (mfa.configured) { res.status(409).json({ message: "MFA 已启用；如需换设备，先解绑再重新绑定" }); return; }
    res.setHeader("Cache-Control", "no-store");
    res.json({ setupToken: signMfaSetupToken(publicUser(user)) });
  }));

  app.post("/api/auth/mfa/disable", requireAuth, loginLimiter, asyncRoute(async (req, res) => {
    const body = z.object({ password: z.string().min(1).max(200), code: z.string().trim().min(6).max(64) }).parse(req.body);
    const store = getStore();
    const user = store.users.find((item) => item.id === req.user!.id && item.status === "active");
    if (!user || !(await verifyPassword(user.password, body.password)).valid) {
      res.status(401).json({ message: "当前密码不正确，未解绑" });
      return;
    }
    const service = store.platformMfa;
    if (!service) { res.status(503).json({ message: "当前部署未启用 MFA 服务（需要 MySQL 持久化）" }); return; }
    await service.disable(req.user!, body.code);
    // 解绑同样作废所有旧令牌（2026-12-16）：防解绑前签发的长令牌继续当
    // 「已过 MFA」的会话用；本人重新登录即可，前端引导回登录页。
    user.authVersion = (user.authVersion || 1) + 1;
    await store.persist();
    await appendAuditLog(store, {
      level: "warning", category: "auth", action: "mfa_disabled",
      message: `${req.user!.name} 解绑两步验证（MFA），旧登录已全部失效`,
      actorId: req.user!.id, actorName: req.user!.name, teamId: req.user!.teamId
    });
    res.json({ configured: false, requiresRelogin: true, message: "MFA 已解绑，请重新登录；下次登录不再需要第二步验证" });
  }));

  app.post("/api/auth/logout", (req, res) => {
    res.clearCookie(AUTH_COOKIE_NAME, { ...sessionCookieOptions(), maxAge: undefined });
    res.clearCookie(CSRF_COOKIE_NAME, { ...csrfCookieOptions(), maxAge: undefined });
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true });
  });

  app.get("/api/auth/me", requireAuth, (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ user: req.user });
  });

  app.get("/api/profile", requireAuth, (req, res) => {
    const user = getStore().users.find((item) => item.id === req.user!.id);
    if (!user) {
      res.status(404).json({ message: "账号不存在" });
      return;
    }
    res.json({ user: accountUser(user) });
  });

  // 二开 2026-12-07：本人修改自己的姓名；用户名一旦注册即锁定，只能在未设置时首次设置。
  app.patch("/api/profile", requireAuth, asyncRoute(async (req, res) => {
    const schema = z.object({
      name: z.string().trim().min(1).max(100).optional(),
      username: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{2,79}$/).max(80).optional()
    });
    const body = schema.parse(req.body);
    const store = getStore();
    const user = store.users.find((item) => item.id === req.user!.id);
    if (!user) {
      res.status(404).json({ message: "账号不存在" });
      return;
    }
    if (body.username !== undefined && body.username.toLowerCase() !== (user.username || "").toLowerCase()) {
      if (user.username) {
        res.status(400).json({ message: "用户名一旦注册即锁定，不可修改" });
        return;
      }
      if (store.users.some((item) => (item.username || "").toLowerCase() === body.username!.toLowerCase() && item.id !== user.id)) {
        res.status(409).json({ message: "用户名已被使用" });
        return;
      }
      user.username = body.username;
    }
    if (body.name !== undefined) {
      user.name = body.name;
      user.avatar = body.name.slice(0, 2).toUpperCase();
    }
    await store.persist();
    res.setHeader("Cache-Control", "no-store");
    res.json({ user: accountUser(user) });
  }));

  app.patch("/api/profile/password", requireAuth, asyncRoute(async (req, res) => {
    const schema = z.object({
      currentPassword: z.string().min(1).max(128),
      // P3-2 FIX (2026-12-06): was min(8) only — now shared 12-char + complexity policy.
      newPassword: strongPasswordSchema,
      confirmPassword: strongPasswordSchema
    });
    const body = schema.parse(req.body);
    if (body.newPassword !== body.confirmPassword) {
      res.status(400).json({ message: "两次输入的新密码不一致" });
      return;
    }
    const store = getStore();
    const user = store.users.find((item) => item.id === req.user!.id);
    if (!user) {
      res.status(404).json({ message: "账号不存在" });
      return;
    }
    const currentPasswordCheck = await verifyPassword(user.password, body.currentPassword);
    if (!currentPasswordCheck.valid) {
      res.status(400).json({ message: "当前密码错误" });
      return;
    }
    const samePasswordCheck = await verifyPassword(user.password, body.newPassword);
    if (samePasswordCheck.valid) {
      res.status(400).json({ message: "新密码不能与当前密码相同" });
      return;
    }
    user.password = await hashPassword(body.newPassword);
    user.authVersion = (user.authVersion || 1) + 1;
    await store.persist();
    res.setHeader("Cache-Control", "no-store");
    res.json({ requiresRelogin: true, message: "密码已修改，请重新登录" });
  }));

  app.patch("/api/profile/theme", requireAuth, asyncRoute(async (req, res) => {
    const schema = z.object({ theme: z.string().max(48).default("rose") });
    const { theme } = schema.parse(req.body);
    const store = getStore();
    const user = store.users.find((item) => item.id === req.user!.id);
    if (!user) {
      res.status(404).json({ message: "账号不存在" });
      return;
    }
    user.theme = theme;
    await store.persist();
    res.json({ theme: user.theme });
  }));
}
