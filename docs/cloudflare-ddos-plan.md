# Cloudflare 抗 DDoS 方案（待大哥账号拍板，勿擅自开通）

日期：2026-12-16。现状：crm.kiroforge.cloud 直连源站 nginx（80/443），UFW 已启用，
外层 nginx 登录限流 10/分钟，fail2ban + SSH 密钥登录。真 DDoS（大流量打满带宽）
源站硬扛无效，必须在流量到源站前清洗——Cloudflare 代理是成本最低的路。

## 需要大哥做的（账号侧，听澜不能代办）
1. 注册/登录 Cloudflare，把 kiroforge.cloud 域名 NS 迁到 Cloudflare（或至少该域名入 CF）。
   注意：同域名下还有中转站等子域名，迁移 NS 前先盘点全部 DNS 记录逐条搬，避免断服。
2. crm 子域名开橙云代理（Proxied）。
3. SSL/TLS 模式选 Full (Strict)，源站装 Cloudflare Origin CA 证书（15 年，免续期）。

## 听澜可代做的（大哥点头后）
1. 源站 nginx 只接受 Cloudflare IP 段回源（UFW/nginx allow CF 段 + deny 其余 80/443），
   防止绕过 CF 直打源站 IP。SSH/其他服务端口不受影响。
2. 真实 IP 还原：nginx real_ip_header CF-Connecting-IP + set_real_ip_from CF 段；
   后端 trust-proxy 跳数随之调整（现 2 跳，加 CF 后重新核），保证限流/审计拿到真实 IP，
   且伪造 XFF 不能换桶（安全批已修的口子不能回退）。
3. WAF/限流规则：/api/auth/login 等登录路径按 IP 限流、挑战异常 UA/国家（按大哥使用地定）、
   开 Bot Fight Mode、Under Attack Mode 仅被打时临时开。
4. 缓存：静态资源可缓存，/api/* 与带 Authorization 的请求 Bypass Cache，避免串数据。
5. 可选 Cloudflare Access：给 crm 加一层邮箱/OTP 门禁（大哥自用场景很合适），
   但会影响 WhatsApp 插件/外部 webhook 回调路径，需逐条放行清单，单独评估。

## 风险与注意
- NS 迁移有传播期，选低峰操作并提前降 TTL。
- 源站 IP 已公开过（证书透明度/历史 DNS），只开橙云不锁回源等于没防直打，必须做第 1 步。
- 免费版有基础 DDoS 防护与限流规则额度，自用足够；被打量大再考虑 Pro。
- 中转站 kiroforge.cloud 主域名是否也入 CF 需大哥单独定，不默认一起迁。
