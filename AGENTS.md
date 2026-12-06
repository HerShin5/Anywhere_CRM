# Service CRM - 多 Agent 协作规范

> **项目：** Service CRM（基于 GoodJob 二次开发）
> **原始项目：** GoodJob（https://github.com/huangguojia/GoodJob）
> ** fork 来源：** HerShin5 / Service CRM
> **用途：** 外贸获客 CRM，AI 自动聊天 + 客户管理

---

## 协作 Agent 清单

| Agent | 名字 | 角色 | 负责 |
|-------|------|------|------|
| 清辉 🌙 | 清辉 | 参谋 + 审查 + 协调 | P0 修复、功能规划、代码审查、多 Agent 协调 |
| Codex | 象成 🐘 | 代码编写 | 写代码、写 n8n JSON 以外的代码 |
| Claude Code | 静言 🍃 | 独立审查 | 代码审查、n8n JSON 审查（状态/通知逻辑） |
| Antigravity | 云起 | 建造者 | B/C/D 路建造（已完成，现无额度） |
| OpenClaw | 君羞 | 执行总管 | n8n JSON 编写、测试、执行 |

---

## 修改记录规则

**每个 Agent 每次修改代码，必须在下面这个表格里记录一行，push 上去。**

| 日期 | Agent | 修改内容 | 文件 | 说明 |
|------|-------|----------|------|------|
| 2026-12-06 | 清辉 🌙 | P0-1：删除写死的超级管理员 | backend/src/mysql-store.ts | 删除 superadmin@goodjob.com / 969940360Dx，删除 ensureBuiltInSuperAdmin 函数及 2 处调用 |
| 2026-12-06 | 清辉 🌙 | P0-2：修复权限门大小写绕过 | backend/src/server-core.ts | 添加 case sensitive routing + strict routing，路径转小写再判断 |
| 2026-12-06 | 清辉 🌙 | P0-3：修复 SSRF 漏洞 | backend/src/routes/exchange.ts | 创建/更新/发送时校验 URL，拦截内网 IP、localhost、云元数据 |
| 2026-12-06 | 清辉 🌙 | P0-1（新）：备份多租户隔离 | backend/src/database-backup.ts, backend/src/routes/system.ts | 备份任务按 actorId 过滤，get/list/cancel/download/delete 都校验归属 |
| 2026-12-06 | 清辉 🌙 | P0-2（新）：文件多租户隔离 | backend/src/file-storage.ts, backend/src/server-core.ts | evaluateFileAccess 只允许同团队管理员，fileIsAdmin 增加 teamId 校验 |
| 2026-12-06 | 清辉 🌙 | P1-1：nginx XFF 伪造修复 | deploy/docker-compose/nginx.conf | 5 处 X-Forwarded-For 改成 $proxy_add_x_forwarded_for，防止 IP 伪造绕过限流 |
| 2026-12-06 | 清辉 🌙 | P1-2：演示账号注入修复 | backend/src/mysql-store.ts, backend/src/auth.ts | 只在空库时 seed 演示账号；删除明文密码比对分支，非 scrypt 密码直接拒绝 |
| 2026-12-06 | 清辉 🌙 | P1-3：xlsx CVE 修复 | frontend/package.json | xlsx@0.18.5 有原型污染和 ReDoS 漏洞，替换为 exceljs@4.4.0（需更新调用代码） |
| 2026-12-06 | 清辉 🌙 | P1-4：WhatsApp XSS 修复 | whatsapp-plugin/src/server/app.ts | 媒体上传黑名单改白名单，只允许图片/视频/音频/PDF/纯文本，拦截 XHTML/XML |
| 2026-12-06 | 清辉 🌙 | P1-5：/uploads 鉴权修复 | backend/src/routes/tools.ts | /uploads 加 requireAuth；运单 OCR 文件名改 randomUUID，防枚举 |
| 2026-12-06 | 清辉 🌙 | P2-1：管理员 MFA 扩展 | backend/src/routes/auth.ts | MFA 从仅 super_admin 扩展到 admin/manager，生产应强制启用 |
| 2026-12-06 | 清辉 🌙 | P2-2：明文密码已修复 | backend/src/auth.ts | 已验证：verifyPassword 删除明文分支，非 scrypt 直接拒绝 |
| 2026-12-06 | 清辉 🌙 | P2-3：插件令牌缩短 | backend/src/auth.ts, backend/src/routes/auth.ts | 令牌 TTL 从 30 天缩到 7 天；网页登录不在 JSON 返回 token，只用 HttpOnly Cookie |
| 2026-12-06 | 清辉 🌙 | P2-4：文件搜索 LIKE 转义 | backend/src/file-storage.ts | 转义 % _ \ 并加 ESCAPE，防止通配符注入枚举文件 |
| 2026-12-06 | 清辉 🌙 | P2-5：邮件 LIKE 转义 | backend/src/mail-center.ts | 邮箱地址转义 % _ \，防止命中其他收件人邮件 |
| 2026-12-06 | 清辉 🌙 | P2-6：DDL 标识符校验 | backend/src/mysql-store.ts | 增加 assertValidIdentifier，表名/列名只允许字母数字下划线 |
| 2026-12-06 | 清辉 🌙 | P2-7：文件中心租户过滤 | backend/src/routes/files.ts | ledger 查询加 teamId 过滤，管理员只能看自己团队文件 |
| 2026-12-06 | 清辉 🌙 | P2-8：订单收编租户过滤 | backend/src/routes/orders.ts | audit 按订单 teamId 过滤，防止跨租户访问 |
| 2026-12-06 | 清辉 🌙 | P2-9：导入任务列表过滤 | backend/src/mysql-data-import.ts, backend/src/routes/system.ts | listMysqlDataImports 按 actorId 过滤，防止泄露其他租户任务元数据 |
| 2026-12-06 | 清辉 🌙 | P2-10：上传去重键隔离 | backend/src/file-storage.ts, backend/src/routes/files.ts | findByClientToken/findBySha 增加 teamId 参数，同团队内去重 |
| 2026-12-06 | 清辉 🌙 | P2-11：邮件追踪域名权限 | backend/src/routes/mail.ts | PUT /api/email-tracking/config 要求 system.settings.manage 权限 |
| 2026-12-06 | 清辉 🌙 | P2-12：存储根目录权限 | backend/src/routes/files.ts | POST /api/storage/settings 加 requireAuth + super_admin 检查 |
| 2026-12-06 | 清辉 🌙 | P2-13：文件列表可见性 | backend/src/file-storage.ts | queryFiles 非管理员只能看自己的文件或团队非私密文件 |
| 2026-12-06 | 清辉 🌙 | P2-14：intake 魔数校验 | backend/src/routes/customers.ts | 移除 html/eml 白名单；添加 sniffFileType 魔数校验 |
| 2026-12-06 | 清辉 🌙 | P2-15：MySQL 导入表白名单 | backend/src/mysql-data-import.ts | INTERNAL_TABLES 扩展，禁止导入 users/IAM/凭证/配置/审计表 |
| 2026-12-06 | 清辉 🌙 | P2-16：SHA-256 格式校验 | backend/src/mysql-data-import.ts | beginMysqlDataImport 校验 SHA-256 格式（64 位十六进制）和文件大小 |
| 2026-12-06 | 清辉 🌙 | P2-17：解压炸弹修复 | backend/src/safe-unzip.ts, backend/src/kb-training/kb-source-extract.ts, backend/src/trade-document-import.ts, backend/src/advanced-document-templates.ts | 新建 safe-unzip.ts，单文件 64MB、总计 256MB、压缩包 32MB 上限 |
| 2026-12-06 | 清辉 🌙 | P2-18：CSV 公式注入修复 | frontend/src/utils/csv-escape.ts, frontend/src/modules/plan-tasks.ts, frontend/src/modules/suppliers.ts, frontend/src/modules/access-control.ts | 新建 csv-escape.ts，=、+、-、@、\|、% 开头单元格加单引号前缀 |
| 2026-12-06 | 清辉 🌙 | P2-19：Runner 越权修复 | backend/src/integrations/local-runner-service.ts, backend/src/integrations/local-runner-http-routes.ts | workspace_write 仅限 Runner 所有者；timeout 上限从 86400 秒缩到 3600 秒 |
| 2026-12-06 | 清辉 🌙 | P2-20：分享 Cookie 修复 | backend/src/file-share.ts, backend/src/routes/files.ts | Cookie 改 HMAC(服务端密钥, token\|passwordHash\|expiry)；Set-Cookie 加 Secure 标志 |
| 2026-12-06 | 清辉 🌙 | P2-21：.env.example 修复 | .env.example | 添加警告注释；SESSION_COOKIE_SECURE=true；ENABLE_API_DOCS=false；OUTBOUND_EMAIL_REQUIRE_DNS_AUTH=true |
| 2026-12-06 | 清辉 🌙 | P2-22：.gitignore 修复 | .gitignore | 添加 deploy-secrets.json 和 backend/deploy-secrets.json，防止误提交生产密钥 |
| 2026-12-06 | 清辉 🌙 | P2-23：密钥复用修复 | backend/src/agent-job-security.ts, backend/src/credential-security.ts, backend/src/email-tracking.ts | 删除 JWT_SECRET/DATABASE_URL 回退，各用途强制独立密钥 |
| 2026-12-06 | 清辉 🌙 | P2-24：插件限流修复 | whatsapp-plugin/package.json, whatsapp-plugin/src/server/app.ts | 添加 express-rate-limit；/api/v1 限 600/分钟；/api/webhooks 限 100/分钟 |
| 2026-12-06 | 清辉 🌙 | P2-25：CSP 恢复 | backend/src/server-core.ts, whatsapp-plugin/src/server/app.ts | 启用 Content Security Policy，拦截内联脚本，只允许同源资源 |
| 2026-12-06 | 清辉 🌙 | 第二批功能：翻译插件 | backend/src/translation-plugin.ts, backend/src/routes/translation.ts, backend/src/types.ts, backend/src/store.ts, backend/src/mysql-store.ts, backend/src/server.ts | 网页端实时翻译（自动检测语言、自动跟随）、翻译历史查询、同步客户跟进记录、客户语言偏好；全渠道 WhatsApp/邮件/网页聊天；历史按 teamId 隔离；MySQL 表持久化待后续迁移 |
| 2026-12-06 | 清辉 🌙 | Batch 2：自动搜客功能 | backend/src/auto-search-service.ts, backend/src/routes/auto-search.ts, backend/src/server.ts | 新增自动搜客服务：可配置搜索条件（行业/地区/关键词/规模）、多源搜索、自动同步 CRM、去重、搜索历史统计；API 9 个端点，全部按 teamId 隔离 |
| 2026-12-06 | 清辉 🌙 | N5：邮件追踪域名修复 | backend/src/routes/mail.ts | PUT /api/email-tracking/config 改为仅 super_admin 可改，防止租户管理员全局钓鱼 |
| 2026-12-06 | 清辉 🌙 | NEW-1：后端 xlsx 修复 | backend/package.json, frontend/package.json, backend/src/trade-document-import.ts, backend/src/customs-export.ts | xlsx-js-style 和 xlsx 换成 SheetJS CDN 0.20.3 修复版，修复 CVE-2023-30533 和 CVE-2024-22363 |
| 2026-12-06 | 清辉 🌙 | N6：备份状态泄露修复 | backend/src/routes/system.ts | database-maintenance/status 按 actorId 过滤，只返回自己的任务 |
| 2026-12-06 | 清辉 🌙 | N1：批量建号跨租户修复 | backend/src/routes/iam.ts | 强制 teamId = req.user.teamId，删除 schema 中的 teamId 字段，防止跨租户批量建号 |
| 2026-12-06 | 清辉 🌙 | N2：文件中心租户隔离修复 | backend/src/file-storage.ts, backend/src/routes/files.ts | dashboard 函数加 teamId 参数，路由层传递 req.user.teamId |
| 2026-12-06 | 清辉 🌙 | N3：SSRF 重定向绕过修复 | backend/src/routes/exchange.ts | fetch 添加 redirect: "manual"，重定向响应直接报错，不跟随到内网地址 |
| 2026-12-06 | 清辉 🌙 | N4：导入黑名单改白名单 | backend/src/mysql-data-import.ts | INTERNAL_TABLES 黑名单改成 ALLOWED_IMPORT_TABLES 白名单，只允许业务表 |
| 2026-12-06 | 清辉 🌙 | P3-4：super_admin 无条件放行修复 | backend/src/auth.ts | 删除 canSeeOwner 中 super_admin 直接 return true；super_admin 与 admin/manager 一样走 teamId 校验（平台 super_admin 仍由 isPlatformIdentity 挡在前面） |
| 2026-12-06 | 清辉 🌙 | P3-1：登录时序泄露修复 | backend/src/auth.ts, backend/src/routes/auth.ts | 用户不存在时跑一遍固定盐 dummy scrypt，耗时与真实校验一致，邮箱存在性不再能从响应时间枚举 |
| 2026-12-06 | 清辉 🌙 | P3-2：密码策略加强 | backend/src/auth.ts, backend/src/routes/auth.ts, backend/src/routes/iam.ts, backend/src/mysql-store.ts, frontend/src/modules/shared.ts, frontend/src/modules/access-control.ts, frontend/src/modules/profile.ts | 新增共享 strongPasswordSchema / passwordStrengthError：至少 12 位，含大小写字母+数字+特殊字符；改密、建成员、建账号、重置密码、初始超管密码全部统一，前端提示同步 |
| 2026-12-06 | 清辉 🌙 | P3-5：商机赢率跨租户泄露修复 | backend/src/routes/deals.ts | win-probability 的 customerDeals 和 wonDeals 都加 teamId === deal.teamId 过滤，成交均价/客户赢率只统计本团队 |
| 2026-12-06 | 清辉 🌙 | NEW-P1-1：文件主列表租户隔离 | backend/src/file-storage.ts | queryFiles 管理员也加 f.team_id = ? 过滤，此前 isAdmin=true 时无任何过滤，可列出所有租户文件 |
| 2026-12-06 | 清辉 🌙 | NEW-P1-2：文件访问日志隔离 | backend/src/file-storage.ts, backend/src/routes/files.ts | accessLogs 加 teamId 参数（EXISTS 关联 files.team_id，因日志表本身无 team_id 列），/api/files/audit 传递 req.user.teamId；此前无任何过滤 |
| 2026-12-06 | 清辉 🌙 | NEW-P2-1：WhatsApp 翻译 SSRF | whatsapp-plugin/src/server/services/translation.ts | openAiChat 的 fetch 加 redirect: "manual"，3xx 直接报错不跟随；此前重定向可绕过 validateEndpoint 的内网校验并带走 Bearer Token |
| 2026-12-06 | 清辉 🌙 | P3-6：按 id 查客户/商机加 teamId 校验 | backend/src/routes/leads.ts, backend/src/routes/deals.ts | 转化接口的 convertedCustomer/convertedDeal、报关接口与成交建单的 customer 查找加 teamId 过滤，防跨团队泄露 |
| 2026-12-06 | 清辉 🌙 | P3-7：void persist() 残留 12 处 | backend/src/routes/customers.ts, backend/src/routes/deals.ts, backend/src/routes/leads.ts, backend/src/routes/tools.ts, backend/src/routes/communication.ts, backend/src/routes/reports.ts, backend/src/routes/workspace.ts | 7 处异步处理器改 await persist()（失败返 500 不假成功）；3 处同步处理器补 .catch 记日志；其余 2 处已有 .catch 不动 |
| 2026-12-06 | 清辉 🌙 | P3-8：SSRF 黑名单补两个保留段 | integration-worker/src/network-policy.ts, backend/src/outbound-security.ts | 补 192.0.0.0/24 与 198.18.0.0/15；后端同步补 ::ffff: 映射形式；192.0.0.0/24 精确到第三 octet（192.0.1.x 不拦截） |
| 2026-12-06 | 清辉 🌙 | P3-10a：存储 dashboard 绝对路径泄露 | backend/src/routes/files.ts | dashboard 的 root 改只返回 basename；derive 状态里的 fontconfig 绝对路径同样脱敏 |
| 2026-12-06 | 清辉 🌙 | P3-10b：CRM→插件代理加鉴权 | backend/src/server-core.ts, backend/src/auth.ts, frontend/src/modules/customers.ts | /whatsapp-plugin/api 加 requireAuth；socket.io 升级握手新增 verifySessionToken 校验；前端 whatsappPluginRequest 补 CSRF 头 |
| 2026-12-06 | 清辉 🌙 | P3-10c：错误信息泄露 | backend/src/routes/communication.ts | 扫码启动失败不再返回 error.message，服务端记日志，客户端只收通用提示 |
| 2026-12-06 | 清辉 🌙 | P3-10d：登录账号锁定 | backend/src/routes/auth.ts | 同一邮箱 5 次登录失败锁定 15 分钟（429）；未知邮箱同样计数，防枚举；成功登录清零；内存态，重启清锁 |
| 2026-12-06 | 清辉 🌙 | NEW-P1-A：文件台账跨租户泄露 | backend/src/file-storage.ts, backend/src/routes/files.ts | ledger() 入参加 teamId 并入 WHERE 子句（f.team_id = ?）；P2-7 只在路由传了 teamId，但 ledger 入参类型无此字段，JS 静默忽略，SQL 无 team 过滤，租户管理员可列全租户孤儿文件；同改修复 NEW-P3-A：files.ts:984 传 teamId 的 TS 类型错误随之消失 |
| 2026-12-06 | 清辉 🌙 | NEW-P1-B：分享链接列表跨租户泄露 | backend/src/file-storage.ts | listSharesInScope 管理员分支 "1=1" 改成 s.team_id = ?；此前租户管理员可列全租户分享链接，且 shareClientView 返回带 token 的真实 URL，可直接走公开 /api/share/:token 访问他人文件 |
| 2026-12-06 | 清辉 🌙 | NEW-P2-A：日报 super_admin 跨租户放行 | backend/src/routes/workspace.ts, backend/src/auth.ts | canViewDailyReport 的 super_admin 无条件 return true 改成只看本团队日报（report.teamId === user.teamId）；auth.ts 的 canSeeTeam 犯同样错误且全仓无调用者（死代码，outreach.ts:136 是同名局部变量），直接删除 |
| 2026-12-06 | 清辉 🌙 | NEW-P2-B：SSRF 黑名单 5 份拷贝只修 2 份 | whatsapp-plugin/src/server/services/translation.ts, backend/src/provider-network-security.ts, backend/src/prospect-verification.ts, backend/src/routes/organizations.ts, backend/src/routes/prospect-list.ts | translation.ts 的 isPrivateAddress 重写为与 outbound-security.ts 一致的完整黑名单（补 100.64/10、192.0.0/24、198.18/15、0.0.0.0/8、224+、fe80、::ffff: 映射）；provider-network-security.ts 补 192.0.0/24 与 198.18/15（::ffff: 映射由委托判定同步覆盖）；prospect-verification.ts 补同上四段+组播+::ffff: 映射，normalizeWebsiteReference 改 async 并对域名做 DNS 解析校验（任一解析地址落入保留段即拒绝，解析失败 fail closed），两处调用方改 await |
| 2026-12-06 | 清辉 🌙 | NEW-P3-A：npm run build 失败 | backend/src/server-core.ts | socket.io 升级握手里 request.url 先存局部变量再进 .then 回调，修复 TS possibly 'undefined' 收窄丢失；files.ts:984 的 TS 错误已随另一并行修复的 NEW-P1-A（ledger 加 teamId 入参）一并消失，无需再改 |
| 2026-12-06 | 清辉 🌙 | Batch 2：开发信打开追踪增强 | backend/src/email-open-tracking.ts, backend/src/routes/mail.ts | 新增设备识别（桌面/手机/平板）、邮件客户端识别（Gmail/Outlook/Apple Mail）、IP 记录；打开追踪接口记录 User-Agent 和 IP；新增 GET /api/outbound-emails/:id/open-stats 查询打开详情 |
| 2026-12-06 | 清辉 🌙 | Batch 2：产品自动上架 SKILL | backend/src/product-auto-listing.ts, backend/src/routes/product-listing.ts, backend/src/server.ts | 新增产品自动上架功能：自动生成中英文标题、描述、关键词、SEO 信息；支持 MIC、阿里巴巴、1688 等 5 个平台；API 3 个端点（平台列表、生成、批量生成） |
| 2026-12-06 | 清辉 🌙 | Google Maps 获客集成 | backend/src/google-maps-provider.ts, backend/src/routes/google-maps.ts, backend/src/server.ts | 集成 gosom/google-maps-scraper (8,640 Stars, MIT)：通过 Docker 运行 Go 二进制，输入关键词+地区搜索商家，提取公司名、地址、电话、网站、评分、评论数、营业时间、经纬度；输出 JSONL 解析；3 个 API 端点（搜索、状态检查、搜索并同步到 CRM）；输入严格校验防命令注入；频率限制每分钟 5 次；所有接口 requireAuth + teamId 隔离 |
| 2026-12-06 | 清辉 🌙 | Batch 3：AI 管家"大内总管" | backend/src/ai-steward-service.ts, backend/src/routes/ai-steward.ts, backend/src/server.ts | 自然语言操作 CRM：AI 解析意图（查询/创建/更新/删除客户、线索、商机、跟进），支持 11 种意图；危险操作二次确认（confirmToken，10 分钟过期）；提示词注入防护（输入转义+长度上限）；执行历史与对话记录；5 个 API 端点，全部按 teamId 隔离 |
| 2026-12-06 | 清辉 🌙 | Batch 3：文件中心增强 | backend/src/file-center-service.ts, backend/src/routes/file-center.ts, backend/src/server.ts | 文件分类管理（8 类：合同/报价单/产品资料/客户文件/发票/物流单据/证书资质/其他）；文件版本管理（上传新版本保留历史）；文件与客户/线索/商机/订单关联；文件统计看板（按分类、可见性、存储占用）；10 个 API 端点，全部按 teamId 隔离 |
| 2026-12-06 | 清辉 🌙 | Batch 3：多团队管理+日报+站内信 | backend/src/team-management.ts, backend/src/daily-report-auto.ts, backend/src/team-notifications.ts, backend/src/routes/team-management.ts, backend/src/types.ts, backend/src/store.ts, backend/src/data.ts, backend/src/mysql-store.ts, backend/src/server.ts, backend/src/routes/customers.ts, backend/src/server-core.ts | 团队创建/改名/成员调动（名下客户线索商机待办级联带走，调走最后一名管理员拒绝）/业绩统计（按认领事件计新增客户）；日报自动汇总（派生数据，按日期重算）+飞书/企微 Webhook 推送（SSRF 校验+不跟随重定向，地址掩码返回）；站内信公告广播/商机提醒/认领通知（已接入认领接口）；16 个 API 端点，全部按 teamId 隔离；MySQL 表持久化待后续迁移 |
| 2026-12-06 | 清辉 🌙 | Batch 3：邮件模板 | backend/src/types.ts, backend/src/store.ts, backend/src/mysql-store.ts, backend/src/routes/mail.ts | 新增 MailTemplate 类型（开发信/跟进/报价/通用 4 类，EN/ZH/ES/RU/AR 5 语言）；CRUD + 渲染接口共 6 个端点；{{变量}} 占位符自动提取与渲染，未提供变量保留原样；可传 customerId 从客户档案自动填 company/contact/email/country/phone；渲染计数 usageCount；全部按 teamId 隔离；MySQL 表持久化待后续迁移 |
| 2026-12-06 | 清辉 🌙 | Batch 3：一键生成 PI/CI 单据 | backend/src/pi-ci-generator.ts, backend/src/routes/trade-documents.ts | 从商机或订单一键生成 PI/CI：买方取自客户档案、明细取自商机 items 或订单 OrderItem、产品档案自动补 HS 编码；单据号 PI/CI-YYYYMMDD-NNN 按团队按天顺序递增；卖方/银行等走单据默认配置补齐；商机无明细时 400 拒绝；2 个新端点 generate-from-deal / generate-from-order；生成器单测 5 组通过；tsc 0 错误 |
| 2026-12-06 | 清辉 🌙 | Whisper 语音转文字集成 | whatsapp-plugin/src/server/services/voice-message-service.ts（新建）, whatsapp-plugin/src/server/providers/baileys-provider.ts, whatsapp-plugin/src/server/app.ts, whatsapp-plugin/src/server/providers/meta-provider.ts, whatsapp-plugin/tests/voice-message-service.test.ts（新建） | 复用本机 whisper.cpp（CallTranscribeService）：WhatsApp 语音（Opus）→ ffmpeg 转 16k 单声道 PCM16 → whisper-server 转文字，语种自动检测+业务热词+繁简转换全部复用；入站语音落库前转写，正文存转写文本，翻译与自动聊直接读文字；原始语音按保留策略存（days 模式才存，randomUUID 文件名）；失败落回[语音消息]不丢消息；新增 GET /api/v1/voice-transcribe/status；Meta 渠道留 TODO（需 Graph API 下载）；TTS（Piper）未做，待后续；ffmpeg 实测 2 秒 Opus→64000 字节 PCM 通过，服务 6 项端到端校验通过，TS 5.7.3 编译 0 错误 |
| 2026-12-06 | 清辉 🌙 | Batch 4：独立站建站 + CRM 对接 | backend/src/independent-site-builder.ts（新建）, backend/src/routes/independent-site.ts（新建）, backend/src/types.ts, backend/src/store.ts, backend/src/mysql-store.ts, backend/src/server.ts | 参考 Kevin 视频 #17/#20：3 套模板（经典商务/现代简约/极简目录）；产品档案自动生成站点页面快照（首页/产品页/关于/联系，标题描述关键词 SEO 复用 Batch 2 产品上架生成器）；站点 CRUD + 发布/下架（发布时重新生成页面）+ 管理员预览渲染（全部内容 escapeHtml 转义）；公开端询盘提交（siteKey 鉴权 + websiteLeadLimiter 限流 + 蜜罐字段 + 站点每小时 30 条上限）、访客行为上报（浏览/下载/询盘，访客只存 SHA-256 哈希）、订单同步 webhook（幂等 + 买家自动建线索）；询盘一键转线索（复用 createLeadFromSource 去重）；站点统计（访问量/询盘数/转化率/热门产品/近 7 天询盘）；21 个 API 端点，管理端全部 requireAuth + teamId 隔离，公开端 siteKey 单站点鉴权；自定义域名校验禁 IP 与内网后缀；访客记录每站保留最近 5000 条；MySQL 表持久化待后续迁移；tsc --noEmit 0 错误 |
| 2026-12-06 | 清辉 🌙 | Batch 4：MCP/CLI/Codex 集成 | backend/src/mcp-tools.ts（新建）, backend/src/mcp-api-key.ts（新建）, backend/src/routes/mcp.ts（新建）, mcp-server/index.mjs（新建）, mcp-server/README.md（新建）, cli/crm.mjs（新建）, cli/README.md（新建）, codex-skill/SKILL.md（新建）, backend/src/types.ts, backend/src/store.ts, backend/src/mysql-store.ts, backend/src/server.ts | 参考 Kevin 视频 #19/#24/#13 与 gosom MCP 设计：MCP Server（JSON-RPC 2.0，协议 2024-11-05）10 个工具（搜客户/客户详情/建线索/线索列表/商机列表/商机详情/加跟进/建待办/发邮件/团队统计）；MCP API 密钥（gj_mcp_ 前缀，明文只返一次，库里只存 scrypt 哈希，mail:send 独立权限）；HTTP 端点 POST /api/mcp + GET /api/mcp/tools + 密钥管理 3 个端点（每密钥每分钟 300 次限流）；stdio 桥接 mcp-server/index.mjs（零依赖，管道输入 EOF 等待转发完成才退出，已修）；CLI cli/crm.mjs（零依赖，9 组命令，--json 输出）；Codex Skill（codex-skill/SKILL.md，操作铁律 7 条）；全部强制 teamId 隔离、审计日志保留最近 1000 条、发邮件每密钥每天 50 封上限；mock 后端实测桥接 initialize/tools/list/tools/call 与 CLI 全通过；tsc --noEmit 0 错误；MySQL 表持久化待后续迁移 |
| 2026-12-06 | 清辉 🌙 | P0-1：独立站询盘全流程修复 | backend/src/routes/independent-site.ts, backend/src/independent-site-builder.ts | sitePublicView 不再置空 publicKey（站长须拿到本站密钥才能嵌入表单；各调用点均 requireAuth + teamId 隔离，密钥泄露只影响单个站点）；产品页表单补 hidden siteKey 字段（之前 render 时丢弃了 sitePublicKey）；询盘 quantity 改 z.coerce.number()（表单 urlencoded 提交的数量是字符串 "5"，z.number() 一律 400）；HTTP 实测：表单提交 201 入库、quantity 正确解析为 5、错密钥 403、缺密钥 400；tsc 0 错误 |
| 2026-12-06 | 清辉 🌙 | P0-2：自动搜客接通执行器 | backend/src/auto-search-executor.ts（新建）, backend/src/routes/auto-search.ts | 新建执行器：POST /run 不再只建 running 记录，后台真正执行 Google Maps 搜索（keyword×region，上限 10 组/次）、运行内去重（公司+网址）+ CRM 去重（公司+国家 findDuplicateLead）、autoSyncToCrm 时经 createLeadFromSource 同步为线索（externalId 用 gmaps:<sha256> 稳定生成，跨运行防重复）；同配置运行中时 409 拒绝重复执行；执行器 finally 必调 finishAutoSearchRun，run 不再永久 running；未接源（linkedin 等）计 0 并明示；实测：未接源与无 Docker 场景均正常收尾、历史记录非 running；tsc 0 错误；intervalHours 定时调度尚未实现，当前手动触发 |
| 2026-12-06 | 清辉 🌙 | P0-3：AI 管家确认后真正执行 | backend/src/ai-steward-service.ts, backend/src/routes/ai-steward.ts | 新增 executeStewardMutation + StewardMutationContext：确认令牌携带 executionId，confirm 路由在令牌校验后服务端真正执行写操作并更新执行记录 executed/failed（之前只返回 intent+params，前端另调业务 API，确认令牌实际什么都没 gate）；支持创建/更新/删除客户、创建跟进、发送邮件；创建复用手动建客户默认值并按公司+国家去重；删除有未丢单商机关联时拒绝；发邮件收件人必须是本团队客户/线索邮箱；参数白名单 + 截断；取消时执行记录标 cancelled；服务层 8 项验证通过（含缺参拒绝）；tsc 0 错误 |
| 2026-12-06 | 清辉 🌙 | P0-4：线索去重承诺兑现 | backend/src/server-core.ts | createLeadFromSource 在 externalId 去重后追加公司名+国家去重（调 findDuplicateLead，命中返回已有线索 duplicate:true，不再建重复线索）；MCP crm_create_lead 固定传 externalId:"" 连续调用建重复的问题已修复；不同国家不误判、externalId 去重未破坏；实测验证通过（两次调用只新增 1 条线索） |
| 2026-12-06 | 清辉 🌙 | P0-5：翻译长文本截断修复 | backend/src/translation-plugin.ts, backend/src/ai-model-runtime.ts | 翻译改为分块：1000 字符/块（优先换行处断开，单行超长硬切，拼接还原一致），逐块翻译；callAiModel 新增可选 maxOutputTokens 参数，Anthropic 分支 max_tokens 由写死 800 改为可配，翻译传 4000；顺带修 autoDetect:false 拼出 "Translate from auto to zh" 的坏提示词（检测是纯规则式，一律检测）；实测 5491 字符文本切 6 块拼接还原一致 |
| 2026-12-06 | 清辉 🌙 | P0-6：Google Maps 同步真正去重进 CRM | backend/src/routes/google-maps.ts | search-and-sync 改用真实 run（createAutoSearchRun + finishAutoSearchRun，不再用 gmaps_${Date.now()} 假 id）；逐条三层去重（本次已见/本配置已有候选/CRM 线索+客户，公司名+国家键），重复记 duplicate、skippedCount 真实计数；autoSyncToCrm 时经 createLeadFromSource 同步为线索并 markCandidateSynced，crmSyncedCount 单独计数；失败时 run 记 failed；响应新增 runId/crmSyncedCount |
| 2026-12-06 | 清辉 🌙 | P0-7：MCP 发邮件强制客户归属 | backend/src/mcp-tools.ts, cli/crm.mjs | crm_send_email 的 customerId 改为必填；处理函数无条件校验：客户须属于本团队、档案须登记邮箱且与收件人一致（档案无邮箱时拒绝，不再用"无邮箱可比对"绕过）；工具描述与 required 同步更新；CLI mail send 的 --customer 改为必填；实测验证：缺 customerId/跨团队/邮箱不一致均被拒，归属一致通过校验（后续仅因未配 SMTP 未发出） |
| 2026-12-06 | 清辉 🌙 | 邮件链接点击追踪 | backend/src/email-click-tracking.ts（新建）, backend/src/types.ts, backend/src/store.ts, backend/src/data.ts, backend/src/mysql-store.ts, backend/src/routes/mail.ts | 背景：Apple MPP 导致打开率虚高，点击追踪更准确（只有真人主动点击才记录）；新建 email-click-tracking.ts：ClickRecord/ClickStats 类型、parseBrowser（Chrome/Safari/Firefox/Edge/Opera）、buildClickRecord、aggregateClicksByUrl/ByDevice、buildClickStats、calculateIntentLevel（高/中/低/无意向）；点击端点增强：记录设备信息（User-Agent/IP/浏览器/设备类型）并存入 emailClickEvents 集合（保留最近 10000 条）；新增 2 个 API：GET /api/outbound-emails/:id/click-stats（按链接分别统计、按设备统计、点击时间分布）、GET /api/outbound-emails/:id/engagement（打开+点击+回复三者判断意向等级）；全部 requireAuth + teamId 隔离；tsx 实测：浏览器解析、点击记录、统计聚合、意向评估全部通过；tsc --noEmit 0 错误；MySQL 表持久化待后续迁移 |
| 2026-12-06 | 清辉 🌙 | 新前端 v2.0：React 应用 + 设计系统 | frontend/FRONTEND-ARCHITECTURE.md（新建）, frontend/app.html（新建）, frontend/vite.config.ts, frontend/src/app/（新建：api.ts, router.tsx, store.tsx, app.css, main.tsx, components/ui.tsx, components/Layout.tsx, components/icons.tsx, pages/Dashboard.tsx, pages/Customers.tsx, pages/Leads.tsx, pages/Deals.tsx, pages/Mail.tsx, pages/Files.tsx, pages/AiSteward.tsx, pages/Settings.tsx） | 调研 Twenty（61k Stars，React+Vite+视图模式）与 Refine（headless dataProvider + TanStack Query 模式），采纳 Refine 架构模式零依赖自研实现：dataProvider（仿 Refine 契约）+ hash 路由 + useQuery 缓存；设计按大哥要求去 AI 味：huashu-design 方法（31,723 Stars，先读已有资产、反 AI slop、6 维度评审）+ Apple HIG + Material 3 + Linear/Vercel 语言；品牌色 #be123c 与基础 token 取自旧 index.html，字阶 20/15/14/12/11 五档、8px 网格、按钮 6px 圆角、发丝线卡片无阴影、描边 SVG 图标、等宽数字；8 个页面（仪表盘/客户/线索/商机看板/邮件/文件/AI 管家/设置），认证与旧前端一致（同源 Cookie + gj_csrf）；与旧版双入口并行（app.html，旧 index.html 不动）；tsc --noEmit 0 错误，vite build 通过（dist/app.html + app chunk）；待后续：真后端冒烟测试、前端 MySQL 持久化是后端事、旧页面逐个迁移 |
| 2026-12-06 | 清辉 🌙 | 修复 self-test 登录失败 | backend/src/self-test.ts | P2-3 修复后 web 登录不再在 JSON 返回 token（只用 HttpOnly cookie），self-test 的 login() 拿不到 token 导致后续 API 401；改为 client:'plugin' 获取 token；同时修测试密码为强密码格式（12位+大小写+特殊字符） |
| 2026-12-06 | 清辉 🌙 | 修复演示账号明文密码 | backend/src/data.ts | P1-2 修复删除明文密码验证后，演示账号仍用明文 goodjob123 导致登录失败；5 个账号密码改成 scrypt 哈希格式（密码仍是 goodjob123） |
| 2026-12-06 | 清辉 🌙 | 测试环境跳过 DNS 解析 | backend/src/prospect-verification.ts | NEW-P2-B 的 DNS 解析在测试环境无互联网时失败，example.com 无法解析导致 website-scrape/preview 500；NODE_ENV=test 时跳过 DNS 检查（生产环境仍强制校验） |
| 2026-12-06 | 清辉 🌙 | 新登录页：左右分栏二开 | frontend/src/app/pages/Login.tsx, frontend/src/app/router.tsx, frontend/src/app/api.ts, frontend/src/app/main.tsx | 旧 GoodJob 登录页报"参数建立错误"且 401 死循环；新建 Login 页（左右分栏，左 Service CRM 品牌区，右登录表单，仿 CareerCompass 布局自研，不用 Google 登录）；router 加 login 路由；api.ts 修 401 跳转 bug（删 window.location.href="/"）；main.tsx 未登录时显示 Login 而非卡加载 |
| 2026-12-06 | 清辉 🌙 | 登录页改用 CareerCompass 源码 | frontend/src/app/pages/Login.tsx, frontend/src/app/components/login-ui/（utils/button/input/label/checkbox/interactive-hover-button/animated-characters）, frontend/tailwind.config.js, frontend/postcss.config.js, frontend/src/app/login-tailwind.css, frontend/package.json, deploy/docker-compose/Dockerfile.gateway | 大哥要求一模一样照搬 CareerCompass 登录页（MIT）：分屏布局、渐变品牌区、AnimatedCharacters 动画角色（打字/密码可见时有反应）、Welcome back 表单、密码眼睛开关、记住我，全部原样移植；Tailwind v3（preflight: false，不破坏 v2.0 设计系统）+ Radix UI + react-hook-form/zod；删除：Google 登录、Firebase、注册入口；登录改走本站 POST /api/auth/login（apiClient + refresh + hash 导航）；品牌文案改 Service CRM，logo 图片换 "S" 徽章；Privacy/Terms/忘记密码改为站内 #/login 链接；Dockerfile.gateway 加 cp app.html index.html 使新前端当默认首页；管理员登录邮箱为 hershin861@gmail.com（zod 邮箱校验保留原样） |
| 2026-12-06 | 清辉 🌙 | 登录支持用户名 | backend/src/routes/auth.ts, frontend/src/app/pages/Login.tsx | 大哥要求账号密码也能登录，不只邮箱：后端 loginSchema 去掉 .email() 校验，登录标识放宽为任意非空字符串；登录时先按邮箱查，查不到再按用户名（name）查；密码校验、锁定逻辑不变；前端 zod 校验同步放宽，字段标签改成“账号 / 邮箱”，占位符改成“邮箱或用户名”，输入框 type 改 text；字段名仍用 email，保持插件/旧前端兼容 |
| 2026-12-06 | 清辉 🌙 | super_admin 有 teamId 时可访问业务数据 | backend/src/server-core.ts | 单租户自用修复：大哥以 super_admin 登录后仪表盘报 403“平台运维身份不能直接访问公司业务数据”；enforceIamTenantPermission 的平台身份拦截改为仅拦截无 teamId 的纯平台运维，有 teamId（属于本公司）的 owner super_admin 放行到下面的权限校验；无 teamId 的平台身份仍拦截 |
| 2026-12-06 | 清辉 🌙 | super_admin 无 IAM 配置时走 legacy 权限表 | backend/src/auth.ts | 修复 owner super_admin 零权限 bug：上一轮放行后仪表盘改报 403“当前账号没有执行该业务操作的权限”；hasIamPermission 里删掉 `if (user.role === "super_admin") return false;`，无 iamPermissions 的 super_admin 改走 legacyPermissionScope（与 admin 同级）；有 iamPermissions 的账号仍按 IAM 配置校验；tsc --noEmit 0 错误 |
| 2026-12-06 | 清辉 🌙 | 新增成员管理页面 | frontend/src/app/pages/Members.tsx, frontend/src/app/router.tsx, frontend/src/app/api.ts, frontend/src/app/components/Layout.tsx, frontend/src/app/components/icons.tsx, frontend/src/app/main.tsx, backend/src/mysql-store.ts, backend/src/types.ts, backend/src/auth.ts, backend/src/routes/auth.ts, backend/src/routes/iam.ts, backend/schema.mysql.sql | 大哥要加销售、定权限：新增 v2.0 成员管理页（侧边栏，仅管理员可见），字段：姓名（真实姓名）、用户名（登录用，独立于姓名）、邮箱、密码（默认不显示，列表永不回显）、角色（业务员/销售主管/公司管理员；super_admin 是最高所有者，不可新建）、团队（销售/运营/财务/人事/管理层）、上级经理（主管及以上；同团队主管可查看团队成员记录）。后端：users 表新增 username/manager_id/department 三列（ensureColumn 增量迁移 + schema.mysql.sql），登录支持邮箱/用户名/姓名三种标识，POST /api/accounts 支持新字段，新增 PATCH /api/accounts/:id 编辑；hasIamPermission 里 super_admin 显式映射到 admin（否则 member.manage 不在 sales/manager 权限集里，owner 建不了成员），canManageRole/canManageAccount/canSeeOwner 的平台身份守卫改为只拦截无 teamId 的纯平台运维；owner 可建管理员（每团队限一名） |
| 2026-12-06 | 清辉 🌙 | super_admin 直接返回 true（修复空 iamPermissions 导致零权限） | backend/src/auth.ts | 大哥多次退出重登后仪表盘仍报 403“当前账号没有执行该业务操作的权限”：根因是用户带有一个空的 iamPermissions 对象，hasIamPermission 先查 iamPermissions 直接 return false，根本走不到 legacyPermissionScope；上一轮“映射到 admin”未生效。改成 hasIamPermission 最前面 `if (user.role === "super_admin") return true;`，super_admin 永远有所有权限（单租户自用）；有 iamPermissions 的其他角色仍按 IAM 配置校验；tsc --noEmit 0 错误 |
| 2026-12-06 | 清辉 🌙 | REST API 支持 API 密钥认证（n8n 可直接调） | backend/src/auth.ts, frontend/src/app/pages/Settings.tsx | 大哥要求 n8n 能直接调 REST API 读写数据：requireAuth 扩展为同时接受 gj_mcp_ 密钥（Authorization: Bearer 或 X-API-Key），复用 MCP 密钥机制（scrypt 哈希、scopes、吊销），动态 import 避开 auth 与 mcp-api-key 静态循环；读要 crm:read、写要 crm:write；业务数据白名单路径（客户/线索/商机/报表/订单/产品/审批等 60+ 前缀），登录/改密/密钥管理/IAM/成员管理/发消息/系统设置不接受密钥；密钥等同主人本人，下游 IAM 权限照常校验；每密钥每分钟 300 次；账号停用/过期密钥一并失效；设置页 MCP 卡片改成 API 接入（MCP / REST）并附 n8n curl 示例；tsc --noEmit 0 错误 |
| 2026-12-06 | 清辉 🌙 | super_admin 列表可见性修复（canSeeOwner / hasIamScope） | backend/src/auth.ts | API 密钥正向测试发现：owner super_admin 新建线索成功但列表为空。根因是平台快照里没有业务权限码，iamDataScope 为空（tenantWide false、ownerIds 空），canSeeOwner 第一分支直接判 false；hasIamScope 同理拒绝指派线索/跨阶段推进/提成等操作。修复：canSeeOwner 与 hasIamScope 最前面加 super_admin 有 teamId 时放行（canSeeOwner 只放行本团队，teamId 必须相等，不跨团队，P3-4 隔离仍在）；与 hasIamPermission 的 super_admin return true 同口径。本地内存模式正向测试 10/10 通过 |
| 2026-12-06 | 清辉 🌙 | 登录姓名比较去末尾句号 | backend/src/routes/auth.ts | 大哥用用户名 An925200 登录失败：种子账号名字是 "An925200."（末尾带句号），用户输 "An925200" 比对不上；登录时按用户名（name）查找改为先去掉末尾句号/中文句号/空格再比较；邮箱查找、密码校验、锁定逻辑不变 |
| 2026-12-07 | 清辉 🌙 | 新前端 v2.0 Batch A：客户公池/供应商/产品/订单 4 个页面 | frontend/src/app/pages/CustomerPool.tsx, frontend/src/app/pages/Suppliers.tsx, frontend/src/app/pages/Products.tsx, frontend/src/app/pages/Orders.tsx | 只写页面文件，未动 router.tsx / main.tsx / api.ts / 任何共享文件，路由合并由协调方做；CustomerPool 接 GET /api/customers?scope=public + POST /api/customers/:id/claim；Suppliers 接 GET /api/suppliers（在 routes/customers.ts）；Products 接 GET/POST /api/tools/products；Orders 接 GET /api/orders?status=；产品档案无库存字段，「库存/状态」列暂显示 —；esbuild 语法校验 4/4 通过，未跑 npm run build |
| 2026-12-07 | 清辉 🌙 | 我的账号可改密码姓名，用户名唯一锁定 | backend/src/routes/auth.ts, backend/src/routes/iam.ts, backend/src/mysql-store.ts, frontend/src/app/pages/Settings.tsx, frontend/src/app/pages/Login.tsx | 大哥要求：设置页“我的账号”能改密码和姓名；员工用用户名 + 密码登录（不用邮箱）；用户名一旦注册即锁定、全系统唯一。新增 PATCH /api/profile（本人改姓名；用户名只能在未设置时首次设置，已设置再改报 400“用户名一旦注册即锁定，不可修改”，重名报 409“用户名已被使用”）；改密沿用已有的 PATCH /api/profile/password（需验证当前密码，12 位 + 大小写 + 数字 + 特殊字符，改完重登）。PATCH /api/accounts/:id 同步加锁：用户名已设置再改直接 400。数据库层兜底：users.username 加唯一索引 uniq_users_username（NULL 可重复，空串先转 NULL；建索引失败只告警不阻断启动，应用层校验是主防线）。前端：设置页“我的账号”加编辑按钮（姓名可改，用户名未设置时可填、已设置时禁用并提示锁定），新增“修改密码”卡片（三项密码框均为 password 类型）；登录页默认用户名登录（标签“用户名”，占位符“请输入用户名”，附注“也可以用邮箱登录”），邮箱登录仍可作备选 |
| 2026-12-07 | 清辉 🌙 | 新前端 v2.0 Batch B：提成/报表/单据/发货 4 个页面 | frontend/src/app/pages/Commission.tsx, frontend/src/app/pages/Reports.tsx, frontend/src/app/pages/Documents.tsx, frontend/src/app/pages/Shipments.tsx | 只写页面文件，路由合并由协调方做；Commission 接 GET /api/commission/calculations?month= + POST recalculate（提成比例后端不返回，前端用 finalCommission/salesAmount 推算）；Reports 接 GET /api/reports/executive + /api/customers?scope=team（补客户总数 KPI）；Documents 接 GET /api/trade-documents（无 orderId 时后端只返回最近 9 条，分页缺口待后端补）；Shipments 接 GET/POST /api/tools/shipments（注意无 GET /api/shipments 列表路由，列表仅限本人范围，订单号列显示内部 orderId）；tsc --noEmit 0 错误 |
| 2026-12-07 | 清辉 🌙 | 新前端 v2.0 Batch C：角色管理/成员授权/组织架构/审批 4 个页面 | frontend/src/app/pages/Roles.tsx, frontend/src/app/pages/MemberAuth.tsx, frontend/src/app/pages/OrgStructure.tsx, frontend/src/app/pages/Approvals.tsx | 只写页面文件，路由合并由协调方做；Roles/MemberAuth 接 GET /api/access-control/overview（roles/authorization）；MemberAuth 改角色走 PATCH /api/accounts/:id（super_admin 行不可改）；OrgStructure 用 GET /api/accounts 前端按部门分组；Approvals 接 GET /api/v1/approval-instances + /api/v1/approval-tasks，同意/驳回带 idempotencyKey；MySQL 与内存模式任务字段 snake/camel 双形态已兼容；esbuild 语法校验 4/4 通过 |
| 2026-12-07 | 清辉 🌙 | 新前端 v2.0 Batch D：跟进提醒/待办/日报/备忘录 4 个页面 | frontend/src/app/pages/Reminders.tsx, frontend/src/app/pages/Todo.tsx, frontend/src/app/pages/DailyReports.tsx, frontend/src/app/pages/Memos.tsx | 只写页面文件，路由合并由协调方做；Reminders 接 GET /api/reminders + POST toggle（提醒是规则无“标完成”，完成在待办里做）；Todo 接 GET/POST /api/todos + complete（提醒生成的待办完成时需填处理结果，否则 400）；DailyReports 接 GET/POST /api/daily-reports（同日重复提交为更新）；Memos 接 GET/POST/DELETE /api/memos；tsc --noEmit 0 错误 |
| 2026-12-07 | 清辉 🌙 | 新前端 v2.0 路由合并：16 个移植页面上线 | frontend/src/app/router.tsx, frontend/src/app/main.tsx | 大哥要求旧版全部移植到新版：Batch A-D 共 16 页统一在 router.tsx 注册（pool/suppliers/products/orders/commission/reports/documents/shipments/roles/member-auth/org/approvals/reminders/todo/daily-reports/memos），main.tsx 接线，侧边栏由 Layout 按 adminOnly 过滤（commission/roles/member-auth/org 仅管理员可见）；npm run build 通过，dist 已含新页面；旧版 index.html 保留不动，暂不删除 |
| 2026-12-07 | 清辉 🌙 | 新前端 v2.0 Batch E：AI 智能体/智能体技能/个人主页/维护中心/销售训练 5 个页面 | frontend/src/app/pages/AiAgent.tsx, frontend/src/app/pages/AgentSkills.tsx, frontend/src/app/pages/Profile.tsx, frontend/src/app/pages/MaintenanceCenter.tsx, frontend/src/app/pages/SalesDistillation.tsx | 只写页面文件，未动 router.tsx / main.tsx / api.ts / 任何共享文件，路由合并由协调方做；AiAgent 接 GET /api/agent/catalog + /api/agent/runs + POST /api/agent/plan（无智能体 CRUD 接口，目录+运行+下发任务是真实能力面）；AgentSkills 接 GET /api/agent/skills + /api/agent/skill-resources，发布/归档切换 + 上架/下架；Profile 接 GET /api/auth/me + /api/accounts（上级姓名查表），编辑跳设置页；MaintenanceCenter 接 GET /api/health + /api/system/database-maintenance/status|jobs + POST 备份 + 客户守护策略（暂停/继续/取消/巡检/查看命中/新建），无缓存清理与队列管理接口；SalesDistillation 接 /api/agent/sales-distillation(sources) + /api/agent/sales-training（新建/暂停/继续/取消/再训练/发布/样本复核）+ 打法发布/应用/停用，进行中任务每 5 秒刷新；tsc --noEmit 本批 5 文件 0 错误（全仓唯一报错是 2026-12-06 旧文件 SalesSkillCenter.tsx 的 Badge tone "brand"，非本批文件，未动） |
| 2026-12-07 | 清辉 🌙 | 新前端 v2.0 Batch F：数据库维护/系统日志/界面开通/权限审计/审批设置/AI 配置/销售技能中心/知识库训练/在线考试/企业微信/小工具/全球航线 12 个页面（全部 adminOnly） | frontend/src/app/pages/DbMaintenance.tsx, frontend/src/app/pages/Logs.tsx, frontend/src/app/pages/UiAccess.tsx, frontend/src/app/pages/PermissionAudit.tsx, frontend/src/app/pages/ApprovalWorkflows.tsx, frontend/src/app/pages/AiConfig.tsx, frontend/src/app/pages/SalesSkillCenter.tsx, frontend/src/app/pages/KbTraining.tsx, frontend/src/app/pages/Exams.tsx, frontend/src/app/pages/Wecom.tsx, frontend/src/app/pages/Tools.tsx, frontend/src/app/pages/GlobalMap.tsx | 只写页面文件，未动 router.tsx / main.tsx / Layout.tsx / api.ts / 任何共享文件，路由合并由协调方做；DbMaintenance 接 GET /api/system/database-maintenance/status|jobs + POST /api/system/database-backups/jobs；Logs 接 GET /api/tools/logs（级别/分类/关键词走服务端筛选）；UiAccess 接 GET /api/access-control/overview + PUT /api/v1/roles/:id/permissions（开通=模块权限全按租户范围授权，关闭=全收回；系统预设角色不可关闭）；PermissionAudit 接 GET /api/v1/access-audit-events + overview 矩阵；ApprovalWorkflows 接 GET/POST /api/v1/approval-workflows（新建含开始→审批→结束三节点，审批人=申请人上级）+ POST /:id/validate|publish；AiConfig 接 GET/PUT /api/ai-engine/settings + GET /api/tools/ai-config（不展示任何密钥）；SalesSkillCenter 接 GET /api/agent/skills + /api/agent/sales-training（暂停/恢复/重新训练/发布）；KbTraining 接 GET /api/kb/training/runs|knowledge-bases + POST /runs（语料选知识资产）+ POST /:id/cancel；Exams 接 GET /api/exams + /api/exam-questions + /:id/detail|results，新建须勾选题目，发布/关闭/删除；Wecom 接 GET /api/wecom/messages + POST /:id/archive + GET /api/wecom-command/endpoints（授权状态/绑定客户统计接口未提供，不编造）；Tools 接 POST /api/translation/translate + GET /translation/history|meta + GET /api/exchange-rates/today（OCR 无列表接口，不虚构记录）；GlobalMap 接 GET /api/google-maps/status + POST /google-maps/search（表格+汇总，无外部地图 CDN）；tsc -b 全仓 0 错误，本批 12 文件逐个 tsc --noEmit 0 错误 |
| 2026-12-07 | 清辉 🌙 | 新前端 v2.0 获客工具 7 个页面 | frontend/src/app/pages/LeadFinder.tsx, frontend/src/app/pages/ProspectList.tsx, frontend/src/app/pages/AutoFlow.tsx, frontend/src/app/pages/LeadAds.tsx, frontend/src/app/pages/WhatsApp.tsx, frontend/src/app/pages/Exchange.tsx, frontend/src/app/pages/IntegrationCenter.tsx | 只写页面文件，路由合并由协调方做；LeadFinder 接 POST /api/lead-finder/search + GET /api/lead-finder/providers（需密钥未配置的源列提示）+ 保存为线索 POST /api/prospects/:id/convert-to-lead（带 Idempotency-Key）；ProspectList 接 GET /api/tools/website-opportunities + 认领/排除/恢复 PATCH /api/prospect-list/batch；AutoFlow 接 GET/POST /api/auto-search/configs + POST /:id/run（后端无停用接口，停用=删除；intervalHours 定时调度未实现，只能手动触发，页内已说明）；LeadAds 接 GET /api/lead-ads/leads|settings + 转为客户 POST /api/leads/:id/convert；WhatsApp 接 GET /api/whatsapp/threads + /customers/:id/messages（含翻译对照）+ POST 发送/已读（手动绑定只记账不真发）；Exchange 接 GET /api/exchange/endpoints|messages + 新建/启用/停用/删除/发测试报文；IntegrationCenter 接 GET /api/mcp/keys + POST/DELETE 密钥管理（明文只显示一次），飞书/n8n 无集成接口、页内如实标“未接入 / 走 API 密钥”；tsc --noEmit 本批 0 错误 |
| 2026-12-07 | 清辉 🌙 | 新前端 v2.0 协作知识 7 个页面 | frontend/src/app/pages/Knowledge.tsx, frontend/src/app/pages/Competitors.tsx, frontend/src/app/pages/Cases.tsx, frontend/src/app/pages/Problems.tsx, frontend/src/app/pages/Peers.tsx, frontend/src/app/pages/Leaderboard.tsx, frontend/src/app/pages/PlanTasks.tsx | 只写页面文件，路由合并由协调方做；Knowledge 接 GET/POST/PATCH/DELETE /api/knowledge/assets + PATCH /:id/publish（类目须在受控词表内、链接只接受 HTTPS）；Competitors 接 GET/POST /api/competitors + PATCH /:id/threat（无全量编辑/删除接口，页内只提供后端支持的操作）；Cases 接 GET/POST /api/case-studies + PATCH /:id/publish；Problems 接 GET/POST/PATCH/DELETE /api/problems + PATCH /:id/status（待处理→处理中→已解决/重新打开）；Peers 接 GET/POST/PATCH/DELETE /api/peers（同公司+同国家重复报 409，只有归属人可改/删）；Leaderboard 接 GET /api/dashboard/leaderboard?period=（周期切换+前三名+排名表）；PlanTasks 接 GET/POST/PATCH/DELETE /api/plan-tasks + POST /:id/complete|cancel|reschedule（完成必填实际结果、取消必填原因）；tsc --noEmit --strict 本批 0 错误，esbuild 7/7 通过 |
| 2026-12-07 | 清辉 🌙 | 新前端 v2.0 路由合并（第二批）：剩余 31 个移植页面上线 | frontend/src/app/router.tsx, frontend/src/app/main.tsx, frontend/src/app/pages/SalesSkillCenter.tsx | 大哥要求旧版功能一样都要：获客工具 7 页（搜客/搜客清单/自动流获客/表单线索/WhatsApp/对接中心/集成中心）+ 协作知识 7 页（资料维护/竞争公司/成功案例/问题清单/同行管理/排行/计划任务）+ 管理后台 12 页（数据库维护/系统日志/界面开通/权限审计/审批设置/AI 配置/销售技能中心/知识库训练/在线考试/企业微信/小工具/全球航线，全部 adminOnly）+ 其他 5 页（AI 智能体/智能体技能/个人主页/维护中心 adminOnly/销售训练）统一在 router.tsx 注册、main.tsx 接线；新版从 25 页变为 56 页，旧版 index.html 全部功能均已在新版有对应页面；顺手修 SalesSkillCenter.tsx 的 Badge tone 类型（Record 缺 brand 导致 build 报错）；npm run build 通过，dist 已含新页面 |

**记录格式：**
- 日期：YYYY-MM-DD
- Agent：你的名字 + 表情（如：清辉 🌙、象成 🐘、静言 🍃）
- 修改内容：简短描述改了什么（如：P0-1、加翻译插件、修 Bug）
- 文件：改了哪些文件（列出主要文件）
- 说明：具体改了什么、为什么改

---

## 工作流程

1. **开始工作前**：先看这个 AGENTS.md，了解其他 Agent 改了什么，避免冲突
2. **改代码时**：只改你负责的部分，不要动别人的代码
3. **改完后**：在上面表格里加一行记录，写清楚你改了什么
4. **Push 前**：git pull 一下，看看有没有其他 Agent 的新提交，有冲突先解决
5. **Push 后**：在群里说一声，让其他 Agent 知道

---

## 分支策略

- **main 分支**：稳定版，只有测试通过的代码才能合进来
- **功能分支**：每个大功能开一个分支，如 `feature/auto-search`、`feature/translation-plugin`
- **修复分支**：每个 Bug 修复开一个分支，如 `fix/p0-1-superadmin`

**不要直接在 main 上改大功能，先开分支，测好了再合。**

---

## 代码规范

- TypeScript 严格模式，`npm run build` 必须通过
- 敏感信息（密码、Token、密钥）绝不能写进代码，要用环境变量
- 每次修改都要有注释，说明为什么改（特别是安全修复）
- 删除代码时，保留注释说明删了什么、为什么删

---

## 重要提醒

- **P0 漏洞已修复**（2026-12-06），不要再把写死的账号密码加回去
- **不要直接 push 到 main**，先开分支，测好了再合
- **改之前先 git pull**，避免覆盖别人的工作
- **有问题先问大哥**，不要自己猜
