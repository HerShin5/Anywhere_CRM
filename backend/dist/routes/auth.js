import QRCode from "qrcode";
import { z } from "zod";
import { AUTH_COOKIE_NAME, createCsrfToken, CSRF_COOKIE_NAME, csrfCookieOptions, dummyPasswordCheck, hashPassword, PLUGIN_TOKEN_TTL_SECONDS, publicUser, requireAuth, sessionCookieOptions, signMfaSetupToken, signToken, strongPasswordSchema, userExpired, verifyMfaSetupToken, verifyPassword } from "../auth.js";
import { getStore } from "../store.js";
import { accountUser, asyncRoute, loginLimiter } from "../server-core.js";
const loginSchema = z.object({
    // 登录标识：邮箱或用户名（二开改动 2026-12-06：放宽 .email() 校验，允许用户名登录）。
    // 仍用 email 字段名，保持插件/旧前端/自测的兼容；值可以是邮箱或用户名。
    email: z.string().trim().min(1).max(180).transform((value) => value.toLowerCase()),
    password: z.string().min(1).max(128),
    /**
     * 谁在登录。`plugin` = WhatsApp 扩展 / 本机插件控制台（跨源、无 cookie、只读 body 里的 token）。
     * 不传或传 `web` = 网页端，仍是 8 小时。
     */
    client: z.enum(["web", "plugin"]).optional()
});
function sendLoginSession(res, sessionUser, mfaVerified = false, options = {}) {
    const pluginClient = options.client === "plugin";
    const token = pluginClient
        ? signToken(sessionUser, { mfaVerified, ttlSeconds: PLUGIN_TOKEN_TTL_SECONDS, scope: "plugin" })
        : signToken(sessionUser, { mfaVerified });
    res.setHeader("Cache-Control", "no-store");
    if (pluginClient) {
        // 不种 cookie：扩展从 web.whatsapp.com 调 CRM，跨源 cookie 本来也带不过去、拿不到，
        // 种下去只会让「网页登录态」和「插件登录态」隐式共用一个 8 小时的开关。
        res.json({ token, user: sessionUser, client: "plugin" });
        return;
    }
    const csrfToken = createCsrfToken();
    res.cookie(AUTH_COOKIE_NAME, token, sessionCookieOptions());
    res.cookie(CSRF_COOKIE_NAME, csrfToken, csrfCookieOptions());
    // P2-3 FIX (2026-12-06): Do not return token in JSON body for web login.
    // Previously, token was returned in both cookie AND JSON body, exposing it
    // to XSS attacks and log leakage. Now web login only uses HttpOnly cookie.
    // Plugin clients still need token in JSON (cross-origin, no cookies).
    res.json({ csrfToken, user: sessionUser });
}
function mfaSetupActor(token) {
    const claims = verifyMfaSetupToken(token);
    if (!claims)
        return null;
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
const loginFailures = new Map();
/** 并发预占：密码校验是 await，并行请求会在锁定生效前全部通过查锁；校验前先占名额。 */
const loginPending = new Map();
function recordLoginFailure(email) {
    const entry = loginFailures.get(email) || { count: 0, lockedUntil: 0 };
    entry.count += 1;
    if (entry.count >= MAX_LOGIN_FAILURES)
        entry.lockedUntil = Date.now() + LOGIN_LOCKOUT_MS;
    loginFailures.set(email, entry);
    // Bound memory against attacker-controlled email enumeration: sweep expired locks.
    if (loginFailures.size > 10_000) {
        const now = Date.now();
        for (const [key, value] of loginFailures) {
            if (value.lockedUntil <= now && value.count < MAX_LOGIN_FAILURES)
                loginFailures.delete(key);
        }
    }
}
export function registerAuthRoutes(app) {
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
        }
        finally {
            const pending = (loginPending.get(lockKey) || 1) - 1;
            if (pending > 0)
                loginPending.set(lockKey, pending);
            else
                loginPending.delete(lockKey);
        }
        if (!user || !passwordCheck.valid) {
            recordLoginFailure(lockKey);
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
        // P2-1 FIX (2026-12-06): Extended MFA to admin and manager roles.
        // Previously, MFA was only available for super_admin, leaving admin/manager
        // accounts vulnerable to credential theft. Now admin, manager, and super_admin
        // can all enroll in MFA. Production should set PLATFORM_MFA_ENFORCED=true
        // to require MFA for all admin-level accounts.
        if (process.env.PLATFORM_MFA_ENFORCED === "true" && ["super_admin", "admin", "manager"].includes(user.role) && store.platformMfa) {
            const mfa = await store.platformMfa.status(sessionUser);
            if (mfa.required && !mfa.configured) {
                res.status(202).json({ mfaRequired: true, mfaSetupRequired: true, setupToken: signMfaSetupToken(sessionUser) });
                return;
            }
            if (mfa.required) {
                const challenge = await store.platformMfa.createChallenge(sessionUser);
                res.status(202).json({ mfaRequired: true, challengeId: challenge.challengeId, expiresAt: challenge.expiresAt, email: sessionUser.email });
                return;
            }
        }
        sendLoginSession(res, sessionUser, false, { client: body.client });
    }));
    app.post("/api/auth/mfa/enroll", loginLimiter, asyncRoute(async (req, res) => {
        const body = z.object({ setupToken: z.string().min(20).max(4000) }).parse(req.body);
        const actor = mfaSetupActor(body.setupToken);
        const service = getStore().platformMfa;
        if (!actor || !service) {
            res.status(401).json({ message: "MFA 注册凭证无效或已过期" });
            return;
        }
        const enrollment = await service.enroll(actor);
        res.setHeader("Cache-Control", "no-store");
        res.json({ ...enrollment, qrCode: await QRCode.toDataURL(enrollment.otpauthUrl, { margin: 1, width: 220 }) });
    }));
    app.post("/api/auth/mfa/confirm", loginLimiter, asyncRoute(async (req, res) => {
        const body = z.object({ setupToken: z.string().min(20).max(4000), code: z.string().trim().min(6).max(64) }).parse(req.body);
        const actor = mfaSetupActor(body.setupToken);
        const service = getStore().platformMfa;
        if (!actor || !service) {
            res.status(401).json({ message: "MFA 注册凭证无效或已过期" });
            return;
        }
        await service.confirmEnrollment(actor, body.code);
        res.json({ configured: true, message: "MFA 已启用，请重新登录" });
    }));
    app.post("/api/auth/mfa/verify", loginLimiter, asyncRoute(async (req, res) => {
        const body = z.object({ email: z.string().trim().email().max(180).transform((value) => value.toLowerCase()), challengeId: z.string().min(20).max(120), code: z.string().trim().min(6).max(64) }).parse(req.body);
        const user = getStore().users.find((item) => item.email.toLowerCase() === body.email && item.status === "active");
        const service = getStore().platformMfa;
        if (!user || !service) {
            res.status(401).json({ message: "MFA 登录挑战无效" });
            return;
        }
        const actor = publicUser(user);
        await service.verifyChallenge(actor, body.challengeId, body.code);
        sendLoginSession(res, actor, true);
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
        const user = getStore().users.find((item) => item.id === req.user.id);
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
        const user = store.users.find((item) => item.id === req.user.id);
        if (!user) {
            res.status(404).json({ message: "账号不存在" });
            return;
        }
        if (body.username !== undefined && body.username.toLowerCase() !== (user.username || "").toLowerCase()) {
            if (user.username) {
                res.status(400).json({ message: "用户名一旦注册即锁定，不可修改" });
                return;
            }
            if (store.users.some((item) => (item.username || "").toLowerCase() === body.username.toLowerCase() && item.id !== user.id)) {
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
        const user = store.users.find((item) => item.id === req.user.id);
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
        const user = store.users.find((item) => item.id === req.user.id);
        if (!user) {
            res.status(404).json({ message: "账号不存在" });
            return;
        }
        user.theme = theme;
        await store.persist();
        res.json({ theme: user.theme });
    }));
}
