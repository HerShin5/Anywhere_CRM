/**
 * 前端自测（React 新版）。
 * 旧版前端退役删除（归档 tag legacy-frontend-final）后，原先读旧 index.html /
 * prototype-api.ts / src/modules 的源码级断言全部失效，这里只保留对新版
 * 入口、路由、产品配置与搬入新版的两个小模块的检查。
 */
import { existsSync, readFileSync } from "node:fs";
import { strict as assert } from "node:assert";
import { calcLeadScore } from "./app/modules/lead-score.js";
import { safeRandomUUID } from "./app/modules/shared.js";
import { WHATSAPP_THEME_MESSAGE } from "./app/modules/whatsapp-theme.js";
import { resolveSunThemeAt, sunTimesShanghai } from "./app/modules/sun-theme.js";
import { classifyWeatherCode, classifyWwoCode } from "./app/modules/weather-bg.js";
import { shanghaiDateKey, shanghaiToday } from "./app/local-date.js";
import { escapeCsvCell, rowsToCsv } from "./utils/csv-escape.js";
import { groupTimelineItems } from "./app/components/timeline-group.js";
import { maskTokenTail, roleLabel, statusLabel } from "./app/labels.js";
import { formatMoney, formatMoneyByCurrency } from "./app/currency.js";
import { CURRENCY_OPTIONS, errorStateText, floatingPanelPosition, formSnapshot, isCommonCurrency, isFormDirty, isImeComposing, isPlainEnter, nextMenuIndex, shouldConfirmModalClose, toastAutoDismissMs } from "./app/components/ui.js";
import { assessProspectQuality } from "./app/pages/prospect-quality.js";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

const exists = (rel: string) => existsSync(new URL(rel, import.meta.url));

let checked = 0;
function check(condition: unknown, message: string) {
  assert.ok(condition, message);
  checked += 1;
}

// 日出日落自动深浅色：成都冬至日出约07:57日落约18:07（北京时间），
// 白天浅、夜晚深、黎明黄昏渐变。
{
  const winter = sunTimesShanghai(2026, 12, 22);
  check(Math.abs(winter.sunriseMin - 477) <= 5, "成都冬至日出应在北京时间07:57±5分");
  check(Math.abs(winter.sunsetMin - 1087) <= 5, "成都冬至日落应在北京时间18:07±5分");
  check(resolveSunThemeAt(600, winter.sunriseMin, winter.sunsetMin).scheme === "light", "白天应浅色");
  check(resolveSunThemeAt(1320, winter.sunriseMin, winter.sunsetMin).scheme === "dark", "夜晚应深色");
  check(resolveSunThemeAt(winter.sunriseMin - 20, winter.sunriseMin, winter.sunsetMin).phase === "dawn", "日出前应黎明阶段");
  check(resolveSunThemeAt(winter.sunsetMin + 10, winter.sunriseMin, winter.sunsetMin).phase === "dusk", "日落后应黄昏阶段");
  const themesSrc = read("./app/modules/themes.ts");
  check(themesSrc.includes('"auto"') && themesSrc.includes("日出至日落"), "主题应有自动模式并注明日出至日落");
  // 天气背景：WMO 代码分类 + 开关默认开 + CSP 只放行 Open-Meteo。
  check(classifyWeatherCode(0).kind === "sunny", "天气代码0应晴");
  check(classifyWeatherCode(3).kind === "cloudy", "天气代码3应阴");
  check(classifyWeatherCode(61).kind === "rain" && classifyWeatherCode(95).kind === "rain", "雨/雷阵雨应雨背景");
  check(classifyWeatherCode(71).kind === "snow", "天气代码71应雪");
  check(classifyWeatherCode(45).kind === "fog", "天气代码45应雾");
  check(themesSrc.includes("weatherBg: true"), "天气背景应默认开");
  const nginxSrc = read("../../deploy/docker-compose/nginx.conf");
  check(nginxSrc.includes("connect-src 'self' https://api.open-meteo.com https://wttr.in;"), "CSP应只放行两个天气接口");
  check(classifyWwoCode(113).kind === "sunny" && classifyWwoCode(149).kind === "fog" && classifyWwoCode(296).kind === "rain" && classifyWwoCode(338).kind === "snow", "wttr兜底代码分类应正确");
  check(!nginxSrc.includes("connect-src 'self';"), "CSP不应残留未放行天气接口的connect-src");
  // 电影配色 3 套：顶栏可换可切回默认、语义色不动、深色变体+流动光影。
  const cssSrc = read("./app/app.css");
  const topbarSrc = read("./app/components/TopbarActions.tsx");
  for (const [id, label, hex] of [["tokyo-midnight","东京午夜","#F4E6D2"],["hongkong-1962","香港1962","#B23532"],["nordic-winter","北欧冬日","#9CB8C6"]] as const) {
    check(themesSrc.includes(id) && themesSrc.includes(label) && themesSrc.includes(hex), `电影配色应含${label}`);
    check(cssSrc.includes(`[data-palette="${id}"]`) && cssSrc.includes(`[data-color-scheme="dark"][data-palette="${id}"]`), `${label}应有浅色+深色变体`);
  }
  check(topbarSrc.includes("电影配色") && topbarSrc.includes("切回原来的样子") && topbarSrc.includes("FILM_PALETTES"), "顶栏外观菜单应有电影配色与切回默认");
  check(cssSrc.includes("@keyframes film-flow") && cssSrc.includes("color-mix(in srgb, var(--sun-bg-top"), "电影配色应有流动光影并与日出日落叠加");
  const filmBlock = cssSrc.slice(cssSrc.indexOf("电影配色 3 套"));
  check(!/--(green|rose|danger|info|amber):/.test(filmBlock), "电影配色不得改语义色");

}

// 入口：单入口 index.html 即 React 新版，标题与挂载点正确。
const indexHtml = read("../index.html");
check(indexHtml.includes("<title>Anywhere_CRM</title>"), "index.html 标题应为 Anywhere_CRM");
check(indexHtml.includes('id="root"'), "index.html 应有 React 挂载点 #root");
check(indexHtml.includes("/src/app/main.tsx"), "index.html 应加载新版入口 main.tsx");
check(!exists("../app.html"), "app.html 已并入 index.html，不应再存在双入口");

// 旧版已删：这些文件回来说明旧前端被误恢复（要恢复请走 tag legacy-frontend-final）。
for (const gone of [
  "./prototype-api.ts",
  "./modules",
  "./customer-map.ts",
  "./planet.ts",
  "./prospect-radar.ts",
  "./integrations/integration-center.ts",
  "./integrations/local-runner-center.ts",
  "../public/assets/map"
]) {
  check(!exists(gone), `旧版文件不应存在：${gone}`);
}

// 构建配置：vite 单入口，网关不再做 app.html 覆盖 hack。
const viteConfig = read("../vite.config.ts");
check(!viteConfig.includes("app.html"), "vite 不应再引用 app.html 双入口");
const gatewayDockerfile = read("../../deploy/docker-compose/Dockerfile.gateway");
check(!gatewayDockerfile.includes("cp -f /usr/share/nginx/html/app.html"), "网关不应再覆盖 index.html");

// 产品配置与标题一致。
const productConfig = JSON.parse(read("../public/product-config.json")) as { productName?: string };
check(productConfig.productName === "Anywhere_CRM", "product-config 产品名应为 Anywhere_CRM");

// 路由：菜单层面的页面一个不少（旧版 56 入口已由新版路由覆盖）。
const router = read("./app/router.tsx");
for (const route of [
  "dashboard", "customers", "leads", "deals", "pool", "orders",
  "documents", "mail", "files", "whatsapp-plugin", "integration-center",
  "module-config", "ai-agent", "exams", "db-maintenance", "permission-audit"
]) {
  check(router.includes(`name: "${route}"`), `路由缺失：${route}`);
}

// WhatsApp 插件主题常量：与插件侧 HOST_THEME_MESSAGE 必须一致，改名断换肤。
check(WHATSAPP_THEME_MESSAGE === "anywhere:theme", "WhatsApp 主题消息常量名不得改");
const pluginTheme = read("../../whatsapp-plugin/src/web/theme.ts");
check(pluginTheme.includes(`HOST_THEME_MESSAGE = "${WHATSAPP_THEME_MESSAGE}"`), "插件侧主题常量与宿主不一致");
const whatsAppPluginPage = read("./app/pages/WhatsAppPlugin.tsx");
check(whatsAppPluginPage.includes("syncWhatsAppFrameTheme"), "WhatsApp 插件页应同步宿主主题");
check(whatsAppPluginPage.includes("appendHostThemeParams"), "WhatsApp 插件页首次装载应带主题参数");

// 搬入新版的两个小模块行为不变。
check(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(safeRandomUUID()), "safeRandomUUID 应生成 v4 UUID");
const strong = calcLeadScore({
  estimatedAmount: 200000, country: "德国", lastActivityAt: "刚刚",
  source: "官网", intent: "高"
} as never);
check(strong.total === 100, `强线索评分应为 100，实际 ${strong.total}`);
const weak = calcLeadScore({} as never);
check(weak.total > 0 && weak.total < strong.total, "空线索评分应低于强线索且不为 0");
check(weak.details.length === 5, "线索评分应有 5 个维度");

// 旧版独有依赖不应再出现在前端 package.json。
const frontendPkg = JSON.parse(read("../package.json")) as {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};
const allDeps = { ...frontendPkg.dependencies, ...frontendPkg.devDependencies };
for (const dep of ["echarts", "globe.gl", "d3-geo", "topojson-client", "world-atlas", "jspdf", "html2canvas", "i18n-iso-countries", "flag-icons"]) {
  check(!(dep in allDeps), `旧版独有依赖不应保留：${dep}`);
}

// xlsx 只许出现在 devDependencies（e2e 生成导入文件用），不进运行时包；
// 此前 e2e 靠 workspace hoist 借后端那份，未声明（治理第 2 批补声明）。
check(!("xlsx" in (frontendPkg.dependencies ?? {})), "xlsx 不应是前端运行时依赖");
check("xlsx" in (frontendPkg.devDependencies ?? {}), "xlsx 应声明为前端 devDependency（e2e 用）");

// 错误边界：页面层（key 随路由重置）+ 应用层两层都在，单页抛错不整站白屏。
const mainTsx = read("./app/main.tsx");
check(mainTsx.includes('variant="app"'), "main.tsx 应有应用层 ErrorBoundary");
check(mainTsx.includes("key={route.name}"), "页面层 ErrorBoundary 应随路由重置");
const errorBoundary = read("./app/components/ErrorBoundary.tsx");
check(errorBoundary.includes("getDerivedStateFromError"), "ErrorBoundary 应实现 getDerivedStateFromError");
check(errorBoundary.includes("重试本页"), "ErrorBoundary 应给重试入口");
// 部署后旧 chunk 自愈：认出动态 import 失败、整页刷新一次、冷却防循环。
const chunkReload = read("./app/chunk-reload.ts");
check(chunkReload.includes("Failed to fetch dynamically imported module"), "chunk 自愈应认动态 import 失败");
check(chunkReload.includes("vite:preloadError"), "chunk 自愈应监听 vite:preloadError");
check(chunkReload.includes("COOLDOWN_MS"), "chunk 自愈应有冷却防循环");
check(errorBoundary.includes("reloadOnceForChunkError"), "ErrorBoundary 遇 chunk 失败应整页刷新自愈");
check(mainTsx.includes("installChunkReloadGuard"), "main.tsx 应装 chunk 自愈守卫");
check(chunkReload.includes("reloadIfStaleEntryBundle"), "启动应自检入口包版本，旧文档对不上自动刷新");
check(chunkReload.includes("index.html?v="), "入口包自检应绕缓存拉 index.html");
check(chunkReload.includes("event.persisted"), "bfcache 恢复时应再查入口包版本");
check(chunkReload.includes("hashchange") && chunkReload.includes("15_000"), "旧标签页跨部署应在切页与每15秒自检入口包");
const storeTsx = read("./app/store.tsx");
check(storeTsx.includes("baseRoleCode(rawMe.role)"), "会话角色应归一到基础码，legacy_finance 不能被当销售线");
const uiAccess = read("./app/pages/UiAccess.tsx");
check(uiAccess.includes("部分开通"), "界面开通部分开通应有文字标签，不只靠颜色");
const ordersPage = read("./app/pages/Orders.tsx");
check(ordersPage.includes("一键标记完成"), "订单交付满 7/7 应有一键标记完成");
check(!ordersPage.includes("请编辑改状态"), "订单不应再让用户编辑改状态");

// 时区“今天”：上海凌晨 00:30（UTC 前一天 16:30）必须是当天，不是 UTC 昨天。
check(shanghaiToday(new Date("2026-12-10T16:30:00.000Z")) === "2026-12-11", "上海凌晨 00:30 的今天应是当天");
check(shanghaiDateKey("2026-12-11T15:59:00.000Z") === "2026-12-11", "上海 23:59 仍是当天");
check(shanghaiDateKey("2026-12-11T16:00:00.000Z") === "2026-12-12", "上海次日 00:00 翻日");

// CSV 公式注入：= + - @ 开头（及前导空白藏公式）导出必须加单引号前缀，
// 客户导出必须走 rowsToCsv，不能手拼。
for (const dangerous of ["=2+5", "+2+5", "-2+5", "@SUM(A1)", " =2+5", "\t=2+5", "=cmd|' /C calc'!A0"]) {
  check(escapeCsvCell(dangerous).startsWith("'"), `CSV 危险单元格未转义：${JSON.stringify(dangerous)}`);
}
check(escapeCsvCell("Nordic Tools AB") === "Nordic Tools AB", "普通 CSV 单元格不应被改");
const csvOut = rowsToCsv([["公司名称", "联系人"], ["=EVIL()", 'A "quoted", Co']]);
check(csvOut.includes(`"'=EVIL()"`), "rowsToCsv 应转义公式并引号包裹");
check(csvOut.includes(`"A ""quoted"", Co"`), "rowsToCsv 应转义内部引号防串列");
const systemDeep = read("./app/pages/deep/SystemDeep.tsx");
check(systemDeep.includes("rowsToCsv("), "客户 CSV 导出必须用 rowsToCsv（csv-escape）");
check(!systemDeep.includes('join(",")'), "SystemDeep 不应再手拼 CSV 行");
check(systemDeep.includes("检查更新失败"), "在线更新检查失败必须明确报错，不能显示已是最新");
check(systemDeep.includes('scope: "team"'), "发系统通知必须走 scope=team 真广播");

// 时间线降噪：连续同订单重复动态折叠一组，重要动态（跟进/WhatsApp）不折叠、断组。
{
  const mk = (id: string, type: string, title: string, content: string) =>
    ({ id, type, title, content, at: "2026-12-08T13:55:00" }) as never;
  const dup = Array.from({ length: 18 }, (_, i) => mk(`o${i}`, "order", "订单动态 · GJ-1", "更新订单条款/明细"));
  const groups = groupTimelineItems([
    mk("a1", "activity", "跟进记录", "确认样品"),
    mk("w1", "whatsapp", "WhatsApp 收到", "hi"),
    ...dup,
    mk("a2", "activity", "跟进记录", "确认样品"),
    mk("oX", "order", "订单动态 · GJ-1", "更新订单条款/明细"),
  ]);
  check(groups.length === 5, `时间线应折叠为 5 组，实际 ${groups.length}`);
  check(groups[2].items.length === 18, "18 条同订单重复动态应折叠为一组");
  check(groups[0].items.length === 1 && groups[1].items.length === 1, "跟进/WhatsApp 不得折叠");
  check(groups[4].items.length === 1, "被重要动态隔开的同类动态不得跨组吞并");
}

// 巡检 C 批：提成下线、未开通标记、人话标签、权限审计同源。
check(!router.includes('name: "commission"'), "提成已下线，路由不应再有 commission");
check(router.includes('label: "地图搜商家"'), "全球航线应改名为地图搜商家");
check(roleLabel("legacy_sales") === "业务员", "legacy_sales 应显示业务员");
check(roleLabel("finance") === "财务", "finance 应显示财务");
check(statusLabel("completed") === "已完成", "completed 应显示已完成");
check(statusLabel("mysql_polling") === "数据库轮询", "mysql_polling 应显示人话");
check(statusLabel("some_unknown_code") === "其他状态", "未知英文状态不得原样上屏");
check(!maskTokenTail("••••1234").includes("1234"), "令牌尾号不得显示");
for (const page of ["GlobalMap", "Mail", "AiConfig", "Wecom", "LeadFinder", "LeadAds"]) {
  check(read(`./app/pages/${page}.tsx`).includes("NotEnabledNotice"), `${page} 应有未开通标记`);
}
// 自动流×爬虫（2026-12-24）：定时已接通不再挂未开通标记；爬虫源字段齐全；五步条已进线索用真同步数。
{
  const autoFlow = read("./app/pages/AutoFlow.tsx");
  check(!autoFlow.includes("NotEnabledNotice") && !autoFlow.includes("定时未开通"), "自动流定时已接通，不应再标未开通");
  check(autoFlow.includes("web_scraper") && autoFlow.includes("目标网址") && autoFlow.includes("CSS 选择器") && autoFlow.includes("隐身模式"), "自动流应有爬虫源网址/选择器/隐身字段");
  check(autoFlow.includes("scheduleEnabled") && autoFlow.includes("按间隔定时自动运行"), "自动流应有定时勾选");
  check(autoFlow.includes("stats?.totalSynced"), "流水线已进线索应用真同步数 totalSynced");
  // 2026-12-24 实测修复：创建后失效重取、手动运行轮询报结果/失败原因、候选与运行记录本页展开
  check(autoFlow.includes('invalidateQueries("auto-search")'), "自动流增删改后应失效缓存再重取，列表不能停在旧数");
  check(autoFlow.includes("/runs?limit=5") && autoFlow.includes("运行失败"), "手动运行应轮询本次运行并报失败原因");
  check(autoFlow.includes("候选与运行记录") && !autoFlow.includes('href="#/prospect-list"'), "查看候选应在本页展开，不能指去搜客清单");
}
const permAudit = read("./app/pages/PermissionAudit.tsx");
check(permAudit.includes("已授权 / 全部") && !permAudit.includes("permissionCount ?? 0"), "权限审计已授权与覆盖必须同源");
const layout = read("./app/components/Layout.tsx");
check(layout.includes("NAV_HIDDEN") && !layout.includes('"commission"'), "导航应去重且无提成入口");

// 全站跑通批（2026-12-12）：状态中文、入口齐全、未开通人话、计数口径。
check(statusLabel("pending_approval") === "待审批", "pending_approval 应显示待审批");
check(statusLabel("exported") === "已导出", "exported 应显示已导出");
check(read("./app/pages/Deals.tsx").includes("推进阶段："), "商机应有推进弹窗");
check(read("./app/pages/Approvals.tsx").includes("单据三方审批"), "审批中心应合并单据待审");
// 自动刷新回归（2026-12-14）：审批中心须订阅失效+轮询+可见重取且单据待审真重取；
// 智能体技能页须轮询+可见重取；单据页失效须覆盖审批中心缓存 key。
const approvalsPage = read("./app/pages/Approvals.tsx");
check(approvalsPage.includes("subscribeCacheInvalidated") && approvalsPage.includes("60_000") && approvalsPage.includes("visibilitychange") && approvalsPage.includes("dq.refetch()"), "审批中心应自动刷新（订阅+轮询+可见）且单据待审真重取");
const agentSkillsPage = read("./app/pages/AgentSkills.tsx");
check(agentSkillsPage.includes("60_000") && agentSkillsPage.includes("visibilitychange"), "智能体技能页应轮询+可见自动刷新");
check(read("./app/pages/Documents.tsx").includes('invalidateQueries("approvals")'), "单据页失效应覆盖审批中心缓存");
check(read("./app/store.tsx").includes("joined = entry.promise"), "useQuery 加入在途请求须跟到派生重取，不能停在旧列表");
check(read("./app/store.tsx").includes("seqByKeyRef") && !read("./app/store.tsx").includes("seqRef.current"), "useQuery seq 须按 key 分开，旧 key 重取不能反杀新 key 写入（新建客户/订单列表不刷新）");
check(read("./app/store.tsx").includes("key === currentKeyRef.current") && read("./app/store.tsx").includes("key !== currentKeyRef.current"), "useQuery 失效/加入补取须守当前 key，旧 key 不得复活重取");
check(read("./app/pages/deep/DocumentDeep.tsx").includes("须先提交审批并集齐财务、销售主管、老板三票"), "单据未审批发送应说明原因");
check(read("./app/pages/Customers.tsx").includes("本范围共"), "客户计数应区分筛选与范围总数");
check(read("./app/pages/Exams.tsx").includes("开始答题"), "考试应有答题入口");
check(read("./app/pages/Competitors.tsx").includes("编辑竞争公司"), "竞争公司应有编辑入口");
check(read("./app/pages/Knowledge.tsx").includes("已归档，不能再发布/归档"), "知识库归档禁用应说明");
check(read("./app/pages/Exchange.tsx").includes("基础 URL（回调地址）"), "对接中心 URL 字段应指明");
check(read("./app/api.ts").includes("humanizeApiMessage"), "API 英文报错应统一中文");
check(permAudit.includes('timeZone: "Asia/Shanghai"'), "权限审计时间应统一上海时区");

check(formatMoney("USD", 137.5, 2) === "$137.50", "USD 必须显示 $ 不是 ¥");
check(formatMoney("CNY", 100) === "¥100", "CNY 显示 ¥");
check(formatMoneyByCurrency([{ currency: "USD", amount: 10 }, { currency: "CNY", amount: 20 }]) === "$10 + ¥20", "多币种分列不相加");
// 币种真下拉：常用四种带中文名点开全显，其他币种保留手输，非常用值不丢；不得退回 datalist。
check(CURRENCY_OPTIONS.map((o) => o.label).join("/") === "USD 美元/CNY 人民币/EUR 欧元/AED 迪拜迪拉姆", "币种常用四种应带中文名");
check(isCommonCurrency("eur") && !isCommonCurrency("GBP") && !isCommonCurrency(""), "非常用币种应走其他手输模式");
check(!read("./app/components/ui.tsx").includes("<datalist"), "币种不得退回 datalist 候选过滤");
check(read("./app/components/ui.tsx").includes(">其他币种</option>"), "币种下拉应保留其他手输入口");
check(read("./app/components/ui.tsx").includes('flexDirection: "column"') && read("./app/app.css").includes(".currency-input"), "币种手输框应换行到下拉下方不溢出弹窗");
check(read("./app/pages/deep/DocumentDeep.tsx").includes("未审批不能正式导出"), "正式导出未审批应醒目提示并禁用");
check(read("./app/pages/Shipments.tsx").includes("关联订单（下拉选择"), "发货关联订单应下拉选择");
check(read("./app/pages/Orders.tsx").includes("确认订单") && read("./app/pages/Orders.tsx").includes("✓ {nextMilestoneName"), "订单应有确认与推进交付入口");
check(read("./app/pages/deep/SystemDeep.tsx").includes("不预填示例"), "客户导入框不预填示例");
// 错误横幅不能误标加载失败：操作类（无重试）原样显示，加载类（带重试）才加前缀且不重复。
check(errorStateText("流程校验未通过：流程至少需要一个审批节点", false) === "流程校验未通过：流程至少需要一个审批节点", "发布/校验拦截不得误标加载失败");
check(errorStateText("保存失败", false) === "保存失败", "保存错误不得误标加载失败");
check(errorStateText("网络异常", true) === "加载失败：网络异常", "加载错误应标加载失败");
check(errorStateText("报表加载失败：请稍后重试", true) === "报表加载失败：请稍后重试", "已有加载失败字样不得重复加前缀");
check(errorStateText("操作被拒绝", true, "操作失败") === "操作失败：操作被拒绝", "label 可覆盖横幅前缀");
const approvalWorkflowsPage = read("./app/pages/ApprovalWorkflows.tsx");
check(approvalWorkflowsPage.includes('else setFormError(`流程校验未通过'), "审批校验未通过必须走错误横幅，不能混进成功提示");

// 2026-12-14 三处小修：供应商筛选计数标注 / 同名上传提示 / 成员密码框打码。
{
  const suppliers = read("./app/pages/Suppliers.tsx");
  check(suppliers.includes("当前筛选") && suppliers.includes("供应商库共"), "供应商计数应分清当前筛选与库内总数");
  check(!suppliers.includes("${rows.length} 家供应商"), "供应商计数不得拿本页行数当总数");
  check(suppliers.includes("ListEmptyState") && suppliers.includes('noun="供应商"'), "供应商搜索无果空态应走统一口径给清除搜索");
  const deepShared = read("./app/pages/deep/DeepShared.tsx");
  check(deepShared.includes("confirmSameNameFileUpload") && deepShared.includes("exactName="), "同名上传应先按 exactName 精确查再提示");
  check(deepShared.includes("已有同名文件") && deepShared.includes("不会覆盖已有文件"), "同名提示应说清已有同名且不覆盖");
  check(read("./app/pages/Files.tsx").includes("confirmSameNameFileUpload(file.name)"), "文件中心直传应走同名提示");
  check(read("./app/pages/deep/FilesDeep.tsx").includes("confirmSameNameFileUpload(file.name)"), "分片上传应走同名提示");
  for (const page of ["Members", "OrgStructure"]) {
    check(
      read(`./app/pages/${page}.tsx`).includes('<Input type="password" value={form.password}'),
      `${page} 成员密码框必须是 type=password 打码输入`,
    );
  }
}

// 前端止血批（2026-12-16）：IME 回车、MFA 独立表单、Exchange 防重复、
// 删除按钮后果一致、长表单 dirty 守卫、登录小屏与 Radix 运行时依赖。
{
  // 中文输入法组词中按回车是选词，绝不能发送/搜索/跳转/加标签。
  check(isPlainEnter({ key: "Enter" }), "普通回车应被认作提交");
  check(!isPlainEnter({ key: "Enter", nativeEvent: { isComposing: true } }), "组词中回车不得提交");
  check(!isPlainEnter({ key: "Enter", isComposing: true }), "isComposing 回车不得提交");
  check(!isPlainEnter({ key: "Enter", keyCode: 229 }), "keyCode 229 组词回车不得提交");
  check(!isPlainEnter({ key: "a" }), "非回车不得提交");
  check(isImeComposing({ nativeEvent: { keyCode: 229 } }), "nativeEvent 229 应认作组词中");
  for (const rel of [
    "./app/components/SavedViews.tsx",
    "./app/components/DatePicker.tsx",
    "./app/pages/WhatsApp.tsx",
    "./app/pages/AiSteward.tsx",
    "./app/pages/Customers.tsx",
    "./app/pages/Competitors.tsx",
    "./app/pages/Logs.tsx",
  ]) {
    const src = read(rel);
    check(src.includes("isPlainEnter"), `${rel} 回车处理必须走 isPlainEnter（IME 守卫）`);
    check(!src.includes('e.key === "Enter"') && !src.includes('e.key !== "Enter"'), `${rel} 不得裸判 Enter 绕过 IME 守卫`);
  }
  check(read("./app/components/CmdkSearchPanel.tsx").includes("isComposing"), "全局搜索组词中回车/Esc 不得操作结果（cmdk 面板守卫）");
  check(read("./app/components/GlobalSearch.tsx").includes("entryRef.current?.blur()"), "全局搜索关闭后入口须失焦，防焦点框与回车复开");
  check(read("./app/app.css").includes(".global-search-entry:focus-visible"), "全局搜索入口键盘焦点须有可见样式");
  check(read("./app/components/GlobalSearch.tsx").includes("createPortal("), "全局搜索遮罩须 Portal 到 body，防顶栏 backdrop-filter 把 fixed 困在顶栏一块");
  check(/\.gs-backdrop \{[^}]*backdrop-filter: blur\(/.test(read("./app/app.css")), "全局搜索遮罩须全屏背景虚化 backdrop blur");
  check(read("./app/components/ui.tsx").includes("输入法组词中按 Esc 是取消选词"), "弹窗组词中 Esc 不得关弹窗");

  // dirty 快照：没改不拦、改了才拦、关掉 confirmClose 不拦。
  const initial = { company: "甲公司", tags: ["VIP"], qty: "1" };
  const snap = formSnapshot(initial);
  check(!isFormDirty({ ...initial, tags: ["VIP"] }, snap), "表单没改不应算 dirty");
  check(isFormDirty({ ...initial, company: "乙公司" }, snap), "表单改过应算 dirty");
  check(isFormDirty({ ...initial, tags: ["VIP", "新标签"] }, snap), "标签增减应算 dirty");
  check(!isFormDirty({ qty: "1", tags: ["VIP"], company: "甲公司" }, snap), "字段顺序不同不应误报 dirty");
  check(!isFormDirty(initial, null), "没有基线快照时不误拦");
  check(shouldConfirmModalClose(true), "dirty 弹窗关闭前应确认放弃");
  check(!shouldConfirmModalClose(false), "未改弹窗应直接关");
  check(!shouldConfirmModalClose(true, false), "confirmClose=false 时不确认");
  const uiSrc = read("./app/components/ui.tsx");
  check(uiSrc.includes("继续编辑") && uiSrc.includes("放弃修改"), "dirty 弹窗应给继续编辑/放弃修改两个明确后果");
  check(uiSrc.includes("ModalCancelButton") && uiSrc.includes("busyRef"), "弹窗取消与保存中关闭应走同一守卫");
  for (const page of ["Customers", "Deals", "Orders", "Members", "OrgStructure", "Documents", "Leads", "Competitors", "Roles", "Reminders", "Exchange", "Knowledge", "Todo", "Shipments"]) {
    const src = read(`./app/pages/${page}.tsx`);
    check(src.includes("dirty={isFormDirty("), `${page} 长表单应接 dirty 守卫`);
    check(src.includes("ModalCancelButton"), `${page} 取消按钮应走 dirty 守卫，不能直关丢表单`);
  }

  // 没改动禁用保存全站铺开 + 邮件模板分页。
  check(uiSrc.includes("export function useEditDirty"), "应有 useEditDirty 编辑未改动判断");
  check(read("./app/pages/Mail.tsx").includes("pageSize={20}"), "邮件模板长列表应分页每页20条");
  for (const page of ["AgentSkills", "AutoFlow", "CustomerPool", "Memos", "PlanTasks", "Products", "Suppliers", "ApprovalWorkflows", "Cases", "Peers", "Problems", "ProspectList", "Mail"]) {
    check(read(`./app/pages/${page}.tsx`).includes("!formDirty"), `${page} 编辑未改动应禁用保存`);
  }
  for (const page of ["Customers", "DailyReports", "Deals", "Documents", "Leads", "OrgStructure", "Reminders", "Shipments", "Todo", "Competitors", "Knowledge", "Members", "Roles"]) {
    check(read(`./app/pages/${page}.tsx`).includes("Boolean(editing) && !isFormDirty("), `${page} 编辑未改动应禁用保存`);
  }
  check(read("./app/pages/Orders.tsx").includes("!isFormDirty(editForm, editBaseline)"), "Orders 编辑未改动应禁用保存");
  check(read("./app/pages/Exams.tsx").includes("!examFormDirty") && read("./app/pages/Exams.tsx").includes("!questionFormDirty"), "Exams 考试/题目编辑未改动应禁用保存");
  check(read("./app/pages/AiConfig.tsx").includes("!modelFormDirty") && read("./app/pages/AiConfig.tsx").includes("!settingsDirty"), "AiConfig 模型/设置未改动应禁用保存");
  check(read("./app/pages/AiConfig.tsx").includes("联网搜索（Exa）") && read("./app/pages/AiConfig.tsx").includes("/api/system-settings/exa") && read("./app/pages/AiConfig.tsx").includes('type="password"'), "AiConfig 须有 Exa Key 页面配置入口且密码框不回显");
  check(read("./app/pages/deep/SystemDeep.tsx").includes("ocrForm === null") && read("./app/pages/deep/SystemDeep.tsx").includes("companyForm === null"), "OCR/公司资料未改动应禁用保存");
  check(read("./app/pages/deep/DocumentDeep.tsx").includes("defaultsForm === null"), "单据公司信息未改动应禁用保存");
  check(read("./app/pages/deep/MailDeep.tsx").includes("!mailboxFormDirty"), "发件邮箱编辑未改动应禁用保存");

  // 登录：MFA 独立表单 + label/aria/autoComplete + 小屏可滚动不裁切。
  const login = read("./app/pages/Login.tsx");
  check(login.includes('autoComplete="username"'), "登录用户名应允许浏览器自动填充");
  check(login.includes('autoComplete="current-password"'), "登录密码应标 current-password");
  check(!login.includes('autoComplete="off"'), "登录页不应关掉自动填充");
  check(login.includes('htmlFor="mfa-code"') && login.includes('id="mfa-code"'), "MFA 验证码框必须有 label 关联");
  check(login.includes('aria-describedby="mfa-code-hint"'), "MFA 验证码框应有 aria 说明");
  check(login.includes('autoComplete="one-time-code"'), "MFA 验证码应标 one-time-code");
  check(login.includes("submitMfaCode() : confirmMfaEnroll()") && login.includes('type="submit"'), "MFA 回车应提交验证码表单");
  check(login.includes("min-h-dvh") && login.includes("overflow-y-auto"), "登录页小屏应可滚动");
  check(!login.includes("max-h-screen overflow-hidden"), "登录页小屏不得裁切表单");

  // Exchange 保存防重复：函数层加锁 + 按钮禁用/保存中文案。
  const exchange = read("./app/pages/Exchange.tsx");
  check(exchange.includes("savingRef.current"), "Exchange 保存应有函数层防重复锁");
  check(exchange.includes("disabled={saving || !form.name.trim() || (Boolean(editing) && !isFormDirty(form, formBaseline))}"), "Exchange 保存中/编辑未改动按钮应禁用");
  check(exchange.includes('saving ? "保存中…" : "保存"'), "Exchange 保存中应明示状态");

  // 删除按钮名与后果一致：删不了先说清，实际停用就写停用。
  const orders = read("./app/pages/Orders.tsx");
  check(orders.includes("voidOrder"), "订单作废入口");
  check(!orders.includes("要删除订单"), "订单不得先弹删除确认再说删不了");
  const documents = read("./app/pages/Documents.tsx");
  check(documents.includes("voidDoc"), "单据作废入口");
  check(!documents.includes("要删除单据"), "单据不得先弹删除确认再说删不了");
  const roles = read("./app/pages/Roles.tsx");
  check(roles.includes("停用角色") && roles.includes("disableRole"), "角色实际停用，按钮应写停用角色");
  check(roles.includes("重新启用") && roles.includes("/api/v1/roles/"), "停用角色须可重新启用且删除走真接口");
  const reminders = read("./app/pages/Reminders.tsx");
  check(reminders.includes(">删除<"), "提醒规则删除入口");

  // Radix 是登录页运行时包，必须在 dependencies，不能只在 devDependencies。
  for (const dep of ["@radix-ui/react-checkbox", "@radix-ui/react-label", "@radix-ui/react-slot"]) {
    check(dep in (frontendPkg.dependencies ?? {}), `${dep} 应是前端运行时依赖`);
    check(!(dep in (frontendPkg.devDependencies ?? {})), `${dep} 不应只放在 devDependencies`);
  }
}

// 前端参考仓小步落地（2026-12-17）：Radix 菜单键盘 / Floating UI flip+shift /
// Sonner toast 暂停口径，只借行为不引新包；stringers 是 iOS 上架栈不装。
{
  // 菜单 ↑↓ 循环、Home/End 首尾、焦点不在菜单内时 ↓ 进首项 ↑ 进末项。
  check(nextMenuIndex(0, 3, "ArrowDown") === 1, "菜单 ↓ 应到下一项");
  check(nextMenuIndex(2, 3, "ArrowDown") === 0, "菜单 ↓ 到底应循环回第一项");
  check(nextMenuIndex(0, 3, "ArrowUp") === 2, "菜单 ↑ 到顶应循环回最后一项");
  check(nextMenuIndex(-1, 3, "ArrowDown") === 0, "焦点不在菜单时 ↓ 应进第一项");
  check(nextMenuIndex(-1, 3, "ArrowUp") === 2, "焦点不在菜单时 ↑ 应进最后一项");
  check(nextMenuIndex(1, 3, "Home") === 0 && nextMenuIndex(1, 3, "End") === 2, "菜单 Home/End 应跳首尾");
  check(nextMenuIndex(1, 3, "Tab") === null && nextMenuIndex(0, 0, "ArrowDown") === null, "非导航键/空菜单不拦截");
  {
    // 顶栏三菜单走 Radix DropdownMenu；商机阶段走全站统一下拉 Select（键盘与其它下拉一致）。
    const topbar = read("./app/components/TopbarActions.tsx");
    check(topbar.includes("@radix-ui/react-dropdown-menu"), "顶栏菜单应走 Radix DropdownMenu");
    const deals = read("./app/pages/Deals.tsx");
    check(deals.includes("<Select") && deals.includes("stage-select-btn"), "商机阶段应走全站统一下拉 Select");
    check(!deals.includes("handleMenuKeyDown") && !deals.includes("createPortal"), "商机阶段不得再用手写菜单（键盘高亮不移、Tab 不关）");
    check(deals.includes("DealActionsMenu") && deals.includes("deals-subtitle") && deals.includes("deals-groups") && deals.includes("anywhere-deals-view-v2") && deals.includes("empty-stages"), "商机页 Apple 风：统计副标题/阶段分组默认/空阶段合并");
    check(deals.includes("deal-edit-btn") && deals.includes("deal-more-btn") && !deals.includes("deal-dots"), "商机行操作主按钮应写「编辑」、其余收进「更多」，不得再用 ···");
    check(deals.includes("加载更多（已显示") && deals.includes("还剩"), "商机加载更多文案应带已显示/共/还剩");
    const ui = read("./app/components/ui.tsx");
    check(ui.includes("@radix-ui/react-dialog"), "Modal 应走 Radix Dialog 行为层");
  }
  check(read("./app/components/TopbarActions.tsx").includes("onOpenChange") && read("./app/components/TopbarActions.tsx").includes("loadRecent"), "铃铛打开（点击/键盘同路）应拉最近通知，不能开空面板");

  // 浮层 flip+shift：下方够放贴下方；下方不够、上方够翻上方；
  // 矮窗口上下都不够夹回视口内；左右贴边夹边，不溢出屏幕。
  const vp = { width: 1000, height: 800 };
  const below = floatingPanelPosition({ left: 100, top: 100, bottom: 140 }, { width: 288, height: 332 }, vp);
  check(below.placement === "bottom" && below.top === 146 && below.left === 100, "浮层下方够放应贴锚点下方");
  const flipped = floatingPanelPosition({ left: 100, top: 700, bottom: 740 }, { width: 288, height: 332 }, vp);
  check(flipped.placement === "top" && flipped.top === 700 - 6 - 332, "浮层下方放不下应翻到锚点上方");
  const short = floatingPanelPosition({ left: 100, top: 180, bottom: 220 }, { width: 288, height: 332 }, { width: 1000, height: 360 });
  check(short.top >= 8 && short.top + 332 <= 360 - 8, "矮窗口浮层应夹回视口内，底部按钮点得到");
  const right = floatingPanelPosition({ left: 950, top: 100, bottom: 140 }, { width: 288, height: 200 }, vp);
  check(right.left === 1000 - 288 - 8, "浮层右贴边应夹回视口内");
  const leftEdge = floatingPanelPosition({ left: -50, top: 100, bottom: 140 }, { width: 288, height: 200 }, vp);
  check(leftEdge.left === 8, "浮层左溢出应夹到边距");
  check(read("./app/components/DatePicker.tsx").includes("floatingPanelPosition("), "日期面板应走统一浮层定位");
  check(read("./app/app.css").includes(".stage-select-item[data-highlighted]"), "阶段菜单键盘高亮项须有可见样式（Radix data-highlighted）");

  // Toast：成功/信息 4 秒、带动作 8 秒、错误不自动消失；悬停/聚焦暂停。
  check(toastAutoDismissMs("success", false) === 4000, "成功 toast 应 4 秒自动消失");
  check(toastAutoDismissMs("info", true) === 8000, "带动作 toast 应留 8 秒");
  check(toastAutoDismissMs("error", false) === 12000 && toastAutoDismissMs("error", true) === 16000, "错误 toast 应 12 秒自动消失不跨页遮挡");
  const toast = read("./app/components/Toast.tsx");
  check(toast.includes('from "sonner"') && toast.includes("visibleToasts={3}"), "toast 渲染应走 sonner 且最多露 3 条");
  check(toast.includes("export function useToast"), "useToast 接口保留，全站调用零改动");
  check(toast.includes("toastAutoDismissMs"), "toast 时长仍走自家口径");
  check(toast.includes("duration: Infinity") && toast.includes("onMouseEnter") && toast.includes("onMouseLeave") && toast.includes("onFocus") && toast.includes("onBlur"), "toast 悬停/聚焦须暂停计时、移开恢复（自管计时，sonner 聚焦不暂停）");
  check(toast.includes("timer.remaining - (Date.now() - timer.startedAt)"), "toast 暂停后恢复应按剩余时间走，不重置整段时长");
  check(toast.includes("clearTimer(id)") && toast.includes("const id = `${kind}:${message}`"), "toast 同文案去重同 id 替换且计时重置");
  check(read("./app/components/Toast.css").includes("[data-close-button]:focus-visible"), "toast 关闭按钮键盘聚焦应有可见焦点环");
  check(toast.includes("pauseSources.hover = false") && toast.includes("timers.size === 0"), "toast 消失后须复位悬停/聚焦暂停，防后续提示卡死堆叠");
  check(read("./app/pages/Cases.tsx").includes("action={canWrite ?"), "成功案例空状态新建入口须按权限隐藏");
  check(read("./app/components/StatusNotice.tsx").includes("visibleLinks"), "页首互链须按路由权限隐藏集成/AI入口");
  check(read("./app/pages/Members.tsx").includes('manager: ["sales"]'), "主管成员管理线只能管业务员，财务/同级不露");
  check(read("./app/pages/Cases.tsx").includes("canWrite && showCreate"), "成功案例新建弹窗非超管不得渲染");
  check(read("./app/pages/Cases.tsx").includes("serverCanWrite"), "成功案例新建须服务端 canWrite 双守");
  check(read("./app/pages/Members.tsx").includes("serverAssignable"), "成员角色下拉须与服务端可指派角色取交集");
  check(read("./app/pages/Members.tsx").includes("角色改不了"), "编辑自己时角色字段须整块隐藏不露当前主管/财务");
  check(read("./app/pages/KbTraining.tsx").includes("r.ownerId === user?.id"), "知识库训练取消按钮只露本人/管理员");
  // Emil 动效口径：登录输入框不 transition-all、扁平无阴影（与 checkbox 同口径）。
  const loginInput = read("./app/components/login-ui/input.tsx");
  check(!loginInput.includes("transition-all"), "登录输入框不得 transition-all，只过渡真变化的属性");
  check(loginInput.includes("shadow-none"), "登录输入框应扁平无阴影");
  check(loginInput.includes("rounded-xl") && loginInput.includes("bg-black/[0.045]") && loginInput.includes("ring-[#0071e3]/25"), "登录输入框须苹果风大圆角柔和填充聚焦蓝环");
  check(read("./app/login-tailwind.css").includes(".login-fixed input:focus-visible{outline:none !important;border-radius:12px"), "登录输入框聚焦须保持12px圆角蓝环，不得被全局方形outline压成尖角");
  // 不盲目全装：Radix 扩用只加 dialog/dropdown-menu，其余仍不装。
  for (const dep of ["motion", "framer-motion", "stringers", "number-flow", "@number-flow/react"]) {
    check(!(dep in allDeps), `不应新增依赖：${dep}`);
  }
  check(allDeps["sonner"] === "2.0.8", "sonner 应锁版本 2.0.8");
  check(allDeps["react-day-picker"] === "10.0.3", "react-day-picker 应锁版本 10.0.3");
  const logs = read("./app/pages/Logs.tsx");
  check(logs.includes('lazy(() => import("../components/DateRangePicker"))'), "日志日期范围应懒加载 day-picker，不进主包");
  check(read("./app/components/DateRangePicker.tsx").includes('mode="range"'), "日期范围试点应走 day-picker range 模式");
  check(logs.includes('"62px 92px 158px minmax(0, 1fr) 84px 146px 20px"'), "日志行列宽应紧凑，信息 pill 右边不留大空白");
  check(read("./app/app.css").includes("width: fit-content; justify-self: start;"), "徽章在网格里不得被拉满整列");
  const topbar = read("./app/components/TopbarActions.tsx");
  check(topbar.includes('lazy(() => import("./PaletteCarousel")') && topbar.includes("compact label=\"电影配色轮播\""), "顶栏外观菜单电影配色应走 embla 轮播且懒加载");
  const drp = read("./app/components/DateRangePicker.tsx");
  check(drp.includes("draftFrom") && drp.includes("onDayClick"), "日期范围应一次打开连选两端，首点不关闭");
}

// 全站验证收尾（2026-12-17）：失败不许静默、指路不许指旧版、本地布局要说清。
{
  const wecom = read("./app/pages/Wecom.tsx");
  check(wecom.includes("归档没成功"), "企微单条归档失败应当场报错，不能静默刷新");
  check(wecom.includes("条没成功"), "企微全部归档应汇总成功/失败条数");
  const settings = read("./app/pages/Settings.tsx");
  check(!settings.includes("旧版界面登录") && !settings.includes("旧版界面的密钥管理"), "设置页不得再指路已退役的旧版界面");
  check(settings.includes("集成中心"), "设置页密钥管理应指路集成中心");
  const whatsapp = read("./app/pages/WhatsApp.tsx");
  check(whatsapp.includes("标已读没成功"), "WhatsApp 标已读失败应提示，不能静默吞掉");
  check(!whatsapp.includes(".catch(() => undefined)"), "WhatsApp 页不得静默吞错误");
  check(read("./app/pages/ModuleConfig.tsx").includes("只保存在这台电脑的这个浏览器里"), "模块配置应明示仪表盘布局仅本机保存");
  check(read("./app/pages/Dashboard.tsx").includes("只保存在这台电脑的这个浏览器里"), "仪表盘编辑布局时应明示布局仅本机保存");
}


// 前端深挖第二批（2026-12-17）：单据服务端分页、知识资产编辑保留链接。
{
  const documents = read("./app/pages/Documents.tsx");
  check(documents.includes("serverPagination={{ total, page, pageSize: 20"), "单据列表应接服务端分页 UI");
  check(documents.includes("/api/trade-documents?page=${page}&pageSize=20"), "单据列表应带 page/pageSize 请求，不全量拉");
  check(documents.includes("useDebouncedValue") && documents.includes("searchTerm"), "单据搜索应防抖走服务端 q，中文类型名映射代码");
  check(!documents.includes('useQuery("trade-documents",'), "单据列表不得再无分页全量请求");
  const knowledge = read("./app/pages/Knowledge.tsx");
  check(knowledge.includes("sourceConfigured"), "知识资产编辑应认 sourceConfigured（列表不回链接本身）");
  check(knowledge.includes("keepExistingSource"), "知识资产编辑留空链接应保留原链接/提取码");
  check(!knowledge.includes("a.sourceUrl") && !knowledge.includes("a.shareCode"), "知识资产不得再指望列表预填链接/提取码");
  check(knowledge.includes("留空不改原链接"), "知识资产编辑须明示留空不改原链接");
}
// 搜客清单质量标注 + 文件同名展示（2026-12-17）：历史条目不删，标清问题可筛选。
{
  const article = assessProspectQuality({ company: "Top 10 Off-Road Accessories Every Owner Needs in 2026", country: "未知", website: "https://x.de/blog/top-10", contact: "待维护", contactInfo: "" });
  check(article.articleLike && article.countryUnknown && article.noContact && !article.contactable, "文章标题+国家未知+无联系方式应三标齐全");
  const real = assessProspectQuality({ company: "Müller-Technik GmbH", country: "德国", website: "https://mueller-technik.de", contactInfo: "sales@mueller-technik.de" });
  check(real.issues.length === 0 && real.contactable, "信息完整的真公司不应被误标");
  const longReal = assessProspectQuality({ company: "International Off Road Accessories Distribution Company Limited", country: "英国", contactInfo: "+44 20 1234" });
  check(!longReal.articleLike, "带公司后缀的长公司名不应标成文章标题");
  const prospectList = read("./app/pages/ProspectList.tsx");
  check(prospectList.includes("疑似文章标题") && prospectList.includes("qualityFilter"), "搜客清单应有质量标注与质量筛选");
  check(prospectList.includes("仍要认领"), "低质量候选认领前应先确认并说清问题");
  const files = read("./app/pages/Files.tsx");
  check(files.includes("同名共") && files.includes("sameNameCount"), "文件列表应标同名份数并可筛出全部同名");
  check(files.includes("已把") && files.includes("移入回收站，可在回收站恢复"), "文件移入回收站后应有成功反馈");
}

// 空状态统一口径（2026-12-22）：搜索空给清除按钮、与真空分开说。
{
  const ui = read("./app/components/ui.tsx");
  check(ui.includes("export function ListEmptyState") && ui.includes("清除搜索") && ui.includes("没有匹配的"), "ListEmptyState 应区分搜索空并给清除搜索按钮");
  for (const page of ["Customers", "Leads", "Deals", "Orders", "Documents", "Todo", "Members", "MemberAuth", "Roles", "Exams", "PlanTasks"]) {
    check(read(`./app/pages/${page}.tsx`).includes("ListEmptyState"), `${page} 空状态应走 ListEmptyState 统一口径`);
  }
  // 商机页搜索无果（allDeals 非空、deals 为空）三视图都应走统一空态给清除搜索，
  // 不能只在真空（allDeals 为空）时才渲染、阶段/看板视图露出「暂无商机」无按钮。
  const dealsPage = read("./app/pages/Deals.tsx");
  check(dealsPage.includes(") : deals.length === 0 ? (") && !dealsPage.includes("deals-no-match"), "商机页搜索无果应整区走 ListEmptyState 给清除搜索，三视图一致");
  // 2026-12-22 看板 C 版（大哥选）：左阶段栏点选/空阶段合并一行/右列表/拖到阶段名/···改阶段
  check(dealsPage.includes("deals-board-c") && dealsPage.includes("deals-board-stages") && dealsPage.includes("deals-board-empty-name") && dealsPage.includes("onStage={changeStage}"), "看板 C 版应左阶段栏+空阶段合并+右列表，改阶段收进···菜单");
  check(dealsPage.includes("minimumFractionDigits: 2") && dealsPage.includes("不含已成交") && dealsPage.includes("deals-idle-filter"), "商机金额应统一两位小数、在途注明不含成交、闲置可点筛选");
  check(dealsPage.includes("按下一步时间升序") && dealsPage.includes("listDeals"), "列表视图应按下一步时间升序并注明口径");
  // 加载更多居中胶囊：宽度贴合文案+毛玻璃，列表底部留悬浮条高度内边距，不整宽压字
  const appCss = read("./app/app.css");
  check(dealsPage.includes("丢单复盘") && dealsPage.includes("/lost") && dealsPage.includes("openLost") && dealsPage.includes("丢单原因分类"), "丢单复盘入口应接后端 /lost，分类+详细原因必填");
  check(dealsPage.includes("重新打开") && dealsPage.includes("/reopen") && dealsPage.includes("openReopen") && dealsPage.includes("回退到阶段") && dealsPage.includes("重新打开原因"), "成交/丢单商机应有重新打开入口，选回退阶段+填原因接后端 /reopen");
  check(dealsPage.includes("has-more-bar") && appCss.includes(".deals-board-more { position: sticky") && appCss.includes("width: fit-content") && appCss.includes(".deals-board-list.has-more-bar { padding-bottom: 76px; }"), "商机加载更多应为居中胶囊悬浮条且列表底部留白");
  check(!dealsPage.includes("已全部显示") && dealsPage.includes("activeList.length > visibleCount") && dealsPage.includes("deals.length>visibleCount"), "商机总数不超过一页/已全部显示时不应显示加载胶囊，只在还有更多时出现（三视图同口径）");
}

// 2026-12-22 千条全量无分页整批：8 页列表走 Table 客户端分页（搜索/筛选过滤后计数），
 // 复选框区（考试选题/知识库语料/外联候选）搜索+只看已选+限量渲染，已选不丢。
{
  for (const page of ["ProspectList", "Cases", "Problems", "Knowledge", "PlanTasks"]) {
    check(read(`./app/pages/${page}.tsx`).includes("pageSize={20}"), `${page} 列表应分页渲染（每页20条），不千条全量`);
  }
  check(read("./app/components/CompetitorTable.tsx").includes("pageSize: 20"), "Competitors 列表应分页渲染（每页20条，TanStack 试点），不千条全量");
  const examsPage = read("./app/pages/Exams.tsx");
  check((examsPage.match(/pageSize=\{20\}/g) || []).length >= 3, "考试/题库/成绩三表都应分页渲染");
  check(examsPage.includes("pickerQuestions.slice(0, pickerVisible)") && examsPage.includes("只看已选") && !examsPage.includes("{questions.map((t) => ("), "新建考试选题弹窗应搜索+限量渲染复选框，不全量1000道");
  const kbPage = read("./app/pages/KbTraining.tsx");
  check((kbPage.match(/pageSize=\{20\}/g) || []).length >= 2 && kbPage.includes("filteredAssets.slice(0, assetVisible)"), "知识库训练批次/知识库应分页，语料复选框应限量渲染");
  const prospectDeep = read("./app/pages/deep/ProspectDeep.tsx");
  check(prospectDeep.includes("filteredCandidates.slice(0, candVisible)") && prospectDeep.includes("detailItems.slice(0, detailVisible)"), "外联批次候选复选框与批次条目应限量渲染");
}

// 全站模拟杂项批（2026-12-22）：新建置顶/计数口径/乐观删除/未知路由/未开通不假装。
{
  const ordersPage2 = read("./app/pages/Orders.tsx");
  check(ordersPage2.includes("已新建，在第一页顶部") && ordersPage2.includes("setPage(1)") && ordersPage2.includes("highlightId"), "新建订单应清筛选回第一页并高亮");
  check(read("../../backend/src/routes/orders.ts").includes("今日（上海）新建置顶"), "订单默认序应今日新建置顶");
  const todoPage = read("./app/pages/Todo.tsx");
  check(todoPage.includes("今日（上海）新建绝对置顶") && todoPage.includes("todo-list-") && todoPage.includes("selectedRowId={highlightId"), "新建待办应置顶第一页并高亮");
  const dailyPage = read("./app/pages/DailyReports.tsx");
  check(dailyPage.includes("每人每天一篇，同日再交会更新当天那篇、总数不变") && dailyPage.includes("当前筛选") && dailyPage.includes("result.created"), "日报应说清同日覆盖总数不变且页眉分清筛选/总数");
  const dealsPage2 = read("./app/pages/Deals.tsx");
  check(dealsPage2.includes("wonArchived") && dealsPage2.includes("其中已归档") && !dealsPage2.includes('d.stage === "成交" && !d.archivedAt'), "商机已成交计数应与成交分组同口径（含归档另注）");
  const leaderboardPage = read("./app/pages/Leaderboard.tsx");
  check(leaderboardPage.includes('formatMoney("USD"') && !leaderboardPage.includes("`¥"), "排行金额应 $ 口径不得写死 ¥");
  check(read("./app/pages/Memos.tsx").includes("当前筛选") && read("./app/pages/Memos.tsx").includes("条备忘"), "备忘页眉应分清筛选数与总数");
  check(approvalsPage.includes("dq.loading") && approvalsPage.includes("iq.data && dq.data"), "审批 loading/页眉应等单据待审请求，不能先报 0 条");
  for (const page of ["Leads", "Suppliers", "Shipments"]) {
    const src = read(`./app/pages/${page}.tsx`);
    check(src.includes("removedIds") && src.includes("删除乐观移除") && src.includes("rows.length <= 1 && page > 1"), `${page} 删除应乐观移除且删空本页回上一页`);
  }
  check(router.includes('"not-found"') && read("./app/main.tsx").includes("页面不存在"), "未知路由应提示页面不存在，不得静默回仪表盘");
  check(read("./app/pages/AiSteward.tsx").includes("/api/ai-steward/status") && read("./app/pages/AiSteward.tsx").includes("AI 管家未开通"), "AI 管家应进页探活标未开通");
  check(read("./app/pages/AiSteward.tsx").includes("refetchOnMount: true") && read("./app/pages/AiSteward.tsx").includes("(notConfigured || statusFailed)") && !read("./app/pages/AiSteward.tsx").includes("messages.some((m) => m.role === \"assistant\""), "AI 管家未配置横幅只认当前状态接口，历史消息提过未配置不得让可用管家一直挂横幅");
  check(read("../../backend/src/routes/ai-steward.ts").includes("/api/ai-steward/status"), "后端应有 AI 管家开通状态探活口");
  check(read("./app/api.ts").includes("timeoutMs: 150_000") && read("./app/pages/AiSteward.tsx").includes("没能生成确认卡"), "AI 管家聊天应等满模型时长且无令牌不留假确认卡");
  check(read("./app/pages/GlobalMap.tsx").includes("dockerAvailable !== true"), "地图搜商家状态未确认可用时应禁用搜索");
  check(read("./app/pages/Wecom.tsx").includes("指令回调端点已全部停用"), "企微端点全停用也应标未开通");
}


// 深色全站审计（2026-12-22）：后段主色块不得把深色 token 刷回浅底（通知未读白底白字根因），
// 写死浅底/深字小件须有深色覆盖；浅色档不许被深色块误伤（覆盖选择器必须带 dark）。
{
  const appCss = read("./app/app.css");
  const darkAt = appCss.indexOf("深色全站审计修复");
  check(darkAt > appCss.indexOf("--brand-tint: #eef6ff"), "深色审计块须在主色统一块之后重申 token");
  const darkBlock = appCss.slice(darkAt);
  check(darkBlock.includes(':root[data-color-scheme="dark"][data-palette]') && darkBlock.includes("--brand-tint: rgba(0, 113, 227, 0.24)") && darkBlock.includes("--amber: #fbbf24"), "深色须重申 brand-tint/amber，通知未读不得白底白字");
  for (const sel of [".deals-idle-filter", ".deal-idle-badge.is-warn", ".kpi-bar", ".funnel-track", ".trend-bar", ".grade-s", ".log-mark", ".topbar-notif-state.is-unread"]) {
    check(darkBlock.includes(`:root[data-color-scheme="dark"] ${sel}`) || darkBlock.includes(sel), `深色覆盖须含 ${sel}`);
  }
  check(!/^\.(deals-idle-filter|kpi-bar|grade-s) \{[^}]*#fbbf24/m.test(appCss.slice(0, darkAt)), "深色值不得写进浅色基础规则");
  check(darkBlock.includes('html:root[data-color-scheme="dark"] .topbar-notif-item.is-unread {') && darkBlock.includes("background: rgba(0, 113, 227, 0.24)") && darkBlock.includes(".topbar-notif-item.is-unread .topbar-notif-subject { color: #fafaf9; }"), "深色通知未读须直接写死深底浅字，不只靠 brand-tint token");
  const logs = read("./app/pages/Logs.tsx");
  check(logs.includes('className="log-mark"') && logs.includes('className="log-sensitive"'), "日志高亮/敏感须挂类供深色覆盖压内联色");
  check(!read("./app/pages/Customers.tsx").includes('"#B45309"'), "客户页闲置色须走 --amber token 不写死深棕");
  const pluginCss = read("../../whatsapp-plugin/src/web/styles.css");
  const pluginDark = pluginCss.slice(pluginCss.indexOf("深色全站审计补口"));
  for (const sel of [".rhythm-hero", ".run-health", ".automation-card-icon.blue", ".followup-item-status.is-failed", ".linked-pill", ".origin-crm_import", ".confirm-impact li", ".button.danger"]) {
    check(pluginDark.includes(sel), `插件深色覆盖须含 ${sel}`);
  }
}


// 商机审查缺陷整批 A（2026-12-22）：客户下拉远程搜索分页/阶段乐观更新/筛选后统计标注。
{
  const dealsA = read("./app/pages/Deals.tsx");
  check(dealsA.includes("CustomerRemoteSelect") && dealsA.includes("api.customers.searchPage") && dealsA.includes("CUSTOMER_PAGE_SIZE = 20"), "新建/编辑商机客户应远程搜索分页，默认只拉 20 个");
  check(!dealsA.includes('api.customers.list("team")') && !dealsA.includes("customers.map"), "商机页不得全量拉/渲染客户表");
  check(dealsA.includes("selectedCustomer") && dealsA.includes("customerCompany") && dealsA.includes("当前客户："), "编辑商机已选客户应独立回显，搜索结果没有也不丢");
  check(read("./app/api.ts").includes("searchPage") && read("../../backend/src/routes/deals.ts").includes("customerCompany"), "客户搜索分页接口与商机带客户名应齐备");
  check(dealsA.includes("applyOptimisticDeal") && dealsA.includes("clearOptimisticDeal") && dealsA.includes("处理中…"), "阶段变更应乐观更新并标处理中防重复");
  check((dealsA.match(/已恢复到原来的/g) || []).length >= 3, "改阶段/丢单/重新打开失败都应回滚并重开表单提示");
  check(dealsA.includes("筛选后统计：") && dealsA.includes("keyword.trim() || idleOnly"), "商机搜索/闲置筛选后顶部统计应标注筛选后统计");
}

// 仪表盘骨架再修（2026-12-22）：刷新先看到的首帧/登录态/路由三层骨架
// 须按卡片布局，不能只有 Dashboard 组件内骨架改了、三层仍通用表格。
{
  const mainTsx = read("./app/main.tsx");
  check(mainTsx.includes("DashboardPageSkeleton") && mainTsx.includes('route.name === "dashboard" ? <DashboardPageSkeleton full />'), "登录态校验中仪表盘应走卡片骨架");
  check(mainTsx.includes('fallback={route.name === "dashboard" ? <DashboardPageSkeleton /> : <PageSkeleton />}'), "路由懒加载仪表盘应走卡片骨架、其余页表格骨架");
  check(mainTsx.includes("anywhere-dashboard-layout") && mainTsx.includes("DASH_SKELETON_DEFAULT"), "仪表盘骨架应按用户布局 rect 摆卡、读不到回落默认");
  const indexHtml = read("../index.html");
  check(indexHtml.includes('dataset.bootRoute') && indexHtml.includes('html[data-boot-route="dashboard"] .boot-skeleton'), "首帧骨架仪表盘路由应摆卡片布局");
  check(read("./app/app.css").includes(".route-skeleton-dash"), "仪表盘路由骨架样式应在 app.css");
}

// 弹窗按钮全站统一+审查小修（2026-12-22 大哥截图新增产品/创建考试按钮不居中像斜的）
{
  const appCss = read("./app/app.css");
  check(appCss.includes(".modal-actions {") && appCss.includes("grid-column: 1 / -1") && appCss.includes(".modal-actions > .btn:last-child { min-width: 112px; }"), "弹窗底部按钮须整行跨列右对齐且保存中定宽不跳");
  check(appCss.includes(".modal-actions > .btn:last-child.is-busy { width: 112px; }") && appCss.includes(".btn.is-busy { opacity: .75; cursor: wait; padding-inline: 12px; gap: 4px; }"), "保存中按钮须定宽不变形、忙碌内边距收紧防撑宽");
  check(read("./app/components/ui.tsx").includes("idleWidthRef") && read("./app/components/ui.tsx").includes("width: idleWidthRef.current"), "全站 Button 忙碌时须锁空闲宽度不变形");
  check(read("./app/components/ui.tsx").includes("stripBusyEllipsis") && read("./app/components/ui.tsx").includes('className="btn-spinner"'), "忙碌按钮须剥掉文案省略号、只留一处跳动三点");
  check(appCss.includes(".btn-spinner i { width: 5px; height: 5px; background: currentColor; animation-duration: .9s; }"), "忙碌三点须有可见跳动效");
  check(appCss.includes(".btn-arrow:hover:not(:disabled) .btn-arrow-label") && appCss.includes("transform: translateX(-11px)") && !appCss.includes(".btn-arrow .btn-arrow-icon { width: 0;"), "新建类按钮箭头须定宽 transform 滑入不动画 width 防生硬重排");
  check(read("./app/components/ui.tsx").includes('className="btn-arrow-label"'), "箭头按钮文案须包 label 才能 transform 左滑让位");
  check(read("./app/components/ui.tsx").includes("900") && read("./app/components/ui.tsx").includes("requestAnimationFrame(tick)"), "A数字滚动须900ms RAF滚动");
  check(read("./app/pages/AiSteward.tsx").includes("aiSteward.conversation") && read("./app/pages/AiSteward.tsx").includes("清空记录") && read("../../backend/src/routes/ai-steward.ts").includes("clearStewardConversation"), "AI管家聊天记录须持久恢复+清空需确认");
  check(read("./app/pages/AiSteward.tsx").includes("StewardMarkdown") && read("./app/pages/AiSteward.tsx").includes("steward-confirm-fields"), "AI管家须Markdown渲染+确认卡字段");
  check(read("./app/pages/AiSteward.tsx").includes("StewardMark") && read("./app/app.css").includes(".steward-beam") && read("./app/app.css").includes(".steward-suggest"), "B+D须6号标识+流光边框+建议卡");
  check(appCss.includes("border:2px solid transparent") && appCss.includes("#64d2ff 70deg") && appCss.includes("#64d2ff 250deg") && !appCss.includes("var(--line) 0 78%"), "AI输入流光须整圈亮色2px边框，不能只剩一小段蓝光");
  check(read("./app/components/ui.tsx").includes("btn-ripple") && read("./app/components/ui.tsx").includes("SlidingTabs") && read("./app/app.css").includes(".seg-pill"), "C须水波纹+标签滑块");
  check(read("./app/app.css").includes("steward-mark-breathe") && read("./app/pages/AiSteward.tsx").includes("active />"), "6号标识须思考呼吸动效");
  check(read("./app/components/ui.tsx").includes("M21 12a9 9 0 1 1-3-6.7") && read("./app/app.css").includes(".refresh-btn .btn-ripple"), "刷新图标须预览SVG样式+水波纹");
  check(appCss.includes(".modal .kanban-col-more") && appCss.includes("background: var(--surface-muted)"), "弹窗内加载更多须次要样式不抢创建主按钮");
  const products = read("./app/pages/Products.tsx");
  check(products.includes("fieldErrors") && products.includes("不能小于 0") && products.includes("messages.join"), "新增产品负数须即时红框、改对清错、保存一次列全");
  check(read("./app/pages/Leads.tsx").includes("邮箱格式不对"), "线索邮箱须格式校验");
  check(read("./app/pages/Orders.tsx").includes('getElementById("order-create-customer")?.focus()'), "订单未选客户保存须聚焦客户下拉");
  check(read("./app/pages/Documents.tsx").includes("卖方（留空用默认）"), "单据卖方标签须短文案不竖排");
  check(read("./app/pages/Customers.tsx").includes("customer-tags-field"), "客户编辑标签须整行不半宽");
  check(read("../../whatsapp-plugin/src/web/styles.css").includes(".modal-actions > .button:last-child { min-width: 120px; }"), "WhatsApp 弹窗按钮须定宽右对齐");
}


// 审查 P1/P2 整批（2026-12-23）
{
  const integration = read("./app/pages/IntegrationCenter.tsx");
  check(integration.includes("activeKeys") && integration.includes("已吊销"), "API 密钥计数须只数有效且显示已吊销状态");
  const approval = read("./app/pages/ApprovalWorkflows.tsx");
  check(approval.includes("triggerConfig: { enabled: false }") || approval.includes("enabled: false"), "审批草稿触发默认不得启用");
  check(approval.includes("DELETE") && approval.includes("删除审批流程"), "审批流程须有删除入口且确认写名");
  const roles = read("./app/pages/Roles.tsx");
  check(roles.includes("重新启用") && roles.includes("role.delete") || roles.includes("重新启用"), "停用角色须可重新启用/删除");
  check(read("./app/pages/deep/MfaDeep.tsx").includes('type={showSecret ? "text" : "password"}'), "MFA 密钥默认须遮罩");
  check(read("./app/pages/Settings.tsx").includes('autoComplete="off"'), "改密当前密码不得浏览器预填");
  check(read("./app/pages/Reports.tsx").includes("导出 Excel") && read("./app/pages/Reports.tsx").includes('type="month"'), "报表须有月份筛选与导出");
  check(read("./app/pages/Tools.tsx").includes("/api/translation/history/"), "翻译历史须有删除入口");
  check(read("./app/pages/deep/PlatformDeep.tsx").includes('"/api/platform/v1/overview"), [])'), "平台概览须自动加载");
}

// 每日备份状态对齐（2026-12-23）
{
  const maintenance = read("./app/pages/MaintenanceCenter.tsx");
  check(maintenance.includes("dailyBackup?.completedAt") && maintenance.includes("每日自动备份"), "维护中心须认每日自动备份真时间");
  check(maintenance.includes("backupCandidates") && maintenance.includes("backupAgeDays"), "备份告警须取应用内与每日备份最近一次");
  check(read("../../deploy/docker-compose/compose.yml").includes(":/run/anywhere-backup-status:ro"), "每日备份状态目录须只读挂载");
  check(!read("../../deploy/docker-compose/compose.yml").includes("/root/backups-daily:"), "备份本体不得挂进容器");
}

// CRM 使用教程（2026-12-23 大哥要求放平台运营）
{
  const platform = read("./app/pages/deep/PlatformDeep.tsx");
  check(platform.includes('label: "使用教程"') && platform.includes("<CrmTutorial />"), "平台运营须有使用教程页签");
  const tut = read("./app/pages/deep/CrmTutorial.tsx");
  for (const word of ["仪表盘","客户与客户公池","商机","WhatsApp","待办","订单","发货","单据与审批","报表","文件中心","邮件中心","AI 管家","搜客","集成中心","成员、角色","维护中心、备份","外观与日出至日落","未开通"]) {
    check(tut.includes(word), `教程须覆盖：${word}`);
  }
  check(tut.includes("用于什么") && tut.includes("作用：") && tut.includes("搜教程"), "教程须讲清用途作用并可搜索");
  // 搜索同义词（2026-12-23 复验：搜「深色」搜不到，正文只有「深浅色/始终深」）
  check(tut.includes("SEARCH_SYNONYMS") && tut.includes("SEARCH_SYNONYMS[x.id]"), "教程搜索须带同义词表");
  for (const word of ["深色", "浅色", "深色模式", "夜间模式", "备份", "恢复", "公池", "丢单", "回款", "回收站", "授权码", "企微", "租户", "快捷键"]) {
    check(tut.includes(word), `教程同义词须含：${word}`);
  }
}

// AI 管家思考中动效 + 提示词仅超管（2026-12-23 大哥定）
{
  const steward = read("./app/pages/AiSteward.tsx");
  check(steward.includes("我是CRM系统管家") && steward.includes("CRM系统管家 · 用一句话操作 CRM") && !steward.includes("大内总管"), "AI 管家开场白与副标题应为 CRM系统管家");
  check(steward.includes("思考中") && steward.includes("thinking-dots") && !steward.includes("想了一下"), "AI 管家等待须是思考中加动效");
  const css = read("./app/app.css");
  check(css.includes("@keyframes thinking-bounce") && css.includes("translateY(-8px)") && css.includes("animation: thinking-bounce .9s"), "思考中三点须明显弹跳（7px/跳高8px/0.9s）");
  check(css.includes(".chat-thinking .thinking-dots i { animation-name: thinking-bounce !important; animation-duration: .9s !important; animation-iteration-count: infinite !important;"), "思考中三点须豁免全局减动效压制（大哥明确要动效）");
  check(steward.includes('user?.role === "super_admin"') && steward.includes("{isSuperAdmin && ("), "提示词入口只展示给 super_admin");
  check(steward.includes("/api/ai-steward/prompt") && steward.includes("恢复默认") && steward.includes("保存提示词"), "提示词须可查看编辑保存恢复默认");
  const route = read("../../backend/src/routes/ai-steward.ts");
  check(route.includes('req.user?.role === "super_admin"') && route.includes("无权查看或修改 AI 管家提示词"), "后端提示词接口须只认 super_admin");
  check(steward.includes("steward-b") && steward.includes("今日盘面") && steward.includes("待你确认"), "AI 管家须为 B 双栏指挥台：左聊天右今日盘面+待确认队列");
  check(route.includes("getAiStewardConfig") && read("../../backend/src/ai-steward-service.ts").includes("getAiStewardConfigs(user)"), "AI 管家状态与聊天须自动用超管模型，其他角色不用各配一份");
  check(steward.includes("超级管理员还没配置 AI 模型") && steward.includes("不用你自己配"), "非超管未开通提示须说清等超管配置、不支去自己配");
}

// input-otp MFA 验证码 + react-dropzone 文件拖放（2026-12-24，锁版本懒加载）
{
  const pkg = JSON.parse(read("../package.json")) as { dependencies: Record<string, string> };
  check(pkg.dependencies["input-otp"] === "1.5.0", "input-otp 须锁版本 1.5.0");
  check(pkg.dependencies["react-dropzone"] === "20.2.3", "react-dropzone 须锁版本 20.2.3");
  const otp = read("./app/components/MfaCodeInput.tsx");
  check(otp.includes('from "input-otp"') && otp.includes("maxLength={6}") && otp.includes("REGEXP_ONLY_DIGITS"), "MFA 验证码须 6 格数字 input-otp");
  check(otp.includes("改用恢复码") && otp.includes("allowRecovery"), "恢复码须保留普通输入切换");
  const login = read("./app/pages/Login.tsx");
  check(login.includes('lazy(() => import("../components/MfaCodeInput")') && !login.includes('from "input-otp"'), "登录页 input-otp 须懒加载不进主包");
  const mfa = read("./app/pages/deep/MfaDeep.tsx");
  check(mfa.includes('lazy(() => import("../../components/MfaCodeInput")') && mfa.includes("allowRecovery"), "设置页 MFA 须懒加载验证码组件、解绑可恢复码");
  const dz = read("./app/components/FileDropzone.tsx");
  check(dz.includes('from "react-dropzone"') && dz.includes("useDropzone") && dz.includes("multiple: true"), "文件拖放须 react-dropzone 多选");
  const files = read("./app/pages/Files.tsx");
  check(files.includes('lazy(() => import("../components/FileDropzone")') && !files.includes('from "react-dropzone"'), "文件页 dropzone 须懒加载不进主包");
  check(files.includes("uploadMany") && files.includes("await upload(file)"), "拖放多文件须顺序走现有 upload 管线");
}

// 五组件（2026-12-24，锁版本懒加载）：dnd-kit待办拖拽/cmdk全局搜索/embla配色轮播/TanStack竞争对手试点/floating-ui Tooltip
{
  const pkg = JSON.parse(read("../package.json")) as { dependencies: Record<string, string> };
  const locked: Record<string, string> = {
    "@dnd-kit/core": "6.3.1", "@dnd-kit/sortable": "10.0.0", "@dnd-kit/utilities": "3.2.2",
    "cmdk": "1.1.1", "embla-carousel-react": "8.6.0", "@tanstack/react-table": "8.21.3", "@floating-ui/react": "0.27.20",
  };
  for (const [name, ver] of Object.entries(locked)) check(pkg.dependencies[name] === ver, `${name} 须锁版本 ${ver}`);
  const sortable = read("./app/components/TodoSortableList.tsx");
  check(sortable.includes('from "@dnd-kit/sortable"') && sortable.includes("KeyboardSensor") && sortable.includes("arrayMove"), "待办拖拽须 dnd-kit sortable+键盘排序");
  const todo = read("./app/pages/Todo.tsx");
  check(todo.includes('lazy(() => import("../components/TodoSortableList")') && !todo.includes('from "@dnd-kit'), "待办页 dnd-kit 须懒加载不进页包");
  check(todo.includes("/api/todos/reorder") && todo.includes("手动排序（拖拽）"), "待办拖拽须落库 reorder 接口");
  const cmdk = read("./app/components/CmdkSearchPanel.tsx");
  check(cmdk.includes('from "cmdk"') && cmdk.includes("shouldFilter={false}") && cmdk.includes("Command.Group"), "全局搜索须 cmdk 分组且后端过滤不二次筛");
  const gs = read("./app/components/GlobalSearch.tsx");
  check(gs.includes('lazy(() => import("./CmdkSearchPanel")') && !gs.includes('from "cmdk"'), "全局搜索 cmdk 须打开才懒加载");
  const embla = read("./app/components/PaletteCarousel.tsx");
  check(embla.includes('from "embla-carousel-react"') && embla.includes("scrollPrev") && embla.includes("scrollSnapList"), "配色轮播须 embla 上下组+圆点");
  const mc = read("./app/pages/ModuleConfig.tsx");
  check(mc.includes('lazy(() => import("../components/PaletteCarousel")') && mc.includes("<PaletteCarousel"), "配色区 embla 须懒加载");
  const tan = read("./app/components/CompetitorTable.tsx");
  check(tan.includes('from "@tanstack/react-table"') && tan.includes("getSortedRowModel") && tan.includes("getPaginationRowModel"), "竞争对手试点须 TanStack 排序+分页");
  const comp = read("./app/pages/Competitors.tsx");
  check(comp.includes('lazy(() => import("../components/CompetitorTable")') && !comp.includes('from "@tanstack'), "竞争对手页 TanStack 须懒加载");
  const ft = read("./app/components/FloatingTooltip.tsx");
  check(ft.includes('from "@floating-ui/react"') && ft.includes("flip(") && ft.includes("shift("), "Tooltip 须 floating-ui 翻面平移防溢出");
  const layout = read("./app/components/Layout.tsx");
  check(layout.includes('lazy(() => import("./FloatingTooltip")') && layout.includes("SidebarTip") && !layout.includes('from "@floating-ui'), "侧栏收起 Tooltip 须 floating-ui 懒加载");
}

// 完整验收整批（2026-12-24）
{
  const deals=read("./app/pages/Deals.tsx");
  check(deals.includes('onClick={() => setOpen(true)}') && !deals.includes('onFocus={() => setOpen(true)}'),"商机客户下拉不得弹窗聚焦自动展开");
  const todo=read("./app/pages/Todo.tsx");
  check(todo.includes('["high", "normal", "low"]'),"待办优先级选项须与默认值 normal 对齐不空白");
  const tf=read("./app/components/TodayFollowups.tsx");
  check(tf.includes("formatTodoDueAt(t.dueAt)") && tf.includes("formatTodoDueAt(r.dueAt)"),"今日待跟进时间须本地格式不露 ISO");
  const cust=read("./app/pages/Customers.tsx");
  check(cust.includes("筛选后的数量，不是全部客户数"),"客户搜索计数须标注筛选后");
  const css=read("./app/app.css");
  check(!css.includes(".dash-edit-hint{position:fixed") && css.includes('data-color-mode="auto"][data-color-scheme="dark"]'),"仪表盘编辑提示不得底部悬浮遮挡且深色背景压暗");
  check(css.includes(".dash-editing .card-head{padding-top:46px}") && css.includes(".dash-editing .card-sub{white-space:normal"),"编辑态副标题须在控件下方整行显示不截断");
  const dash=read("./app/pages/Dashboard.tsx");
  check(dash.includes("布局只保存在这台电脑") && !dash.includes("dash-edit-hint"),"编辑提示须放页头副标题不悬浮");
  check(css.includes(".dash-editing .card-head-actions{position:absolute") && css.includes(".dash-editing .card-head{flex-wrap:nowrap}"),"仪表盘编辑控件须悬浮不进标题栏流，进出编辑卡片不重排");
  const ws=read("../../whatsapp-plugin/src/web/pages/WorkspacePage.tsx");
  check(!ws.includes('followup-item${linkedTodo'),"WhatsApp 跟进卡不得套 crm-todo 两列裁切");
}
// 登录修复（2026-12-24 新账号登录卡住）
{
  const input=read("./app/components/login-ui/input.tsx");
  check(input.includes("bg-white") && input.includes("text-gray-900"),"登录输入框白底须深色字，不得白底白字");
  const login=read("./app/pages/Login.tsx");
  check(!login.includes("login-page") && login.includes("bg-gradient-to-br from-gray-400") && login.includes("bg-white text-gray-900") && !input.includes("dark:"),"登录页背景固定原始右半固定浅色不随深色变黑（大哥2026-12-24纠正：不跟随系统内背景）");
  const btn=read("./app/components/login-ui/interactive-hover-button.tsx");const cb=read("./app/components/login-ui/checkbox.tsx");
  check(btn.includes("bg-[#1d1d1f]") && btn.includes("rounded-xl") && !btn.includes("amber") && cb.includes("bg-[#1d1d1f]"),"登录页B黑白极简：黑色按钮+黑色勾选，左小人右白底苹果输入框（大哥2026-12-24选B）");
  check(login.includes("登录状态没建立") && login.includes("const me = await refresh()"),"登录后会话没建立须显报错，不得假跳 dashboard 停表单");
}
// 主管成员下拉+遮罩残留（2026-12-25）
{
  const members=read("./app/pages/Members.tsx");
  check(members.includes("assignableRoles.some((r) => r.value === form.role)"),"当前角色不在可指派清单时角色字段整块隐藏，不露主管/财务补位");
  const org=read("./app/pages/OrgStructure.tsx"); const auth=read("./app/pages/MemberAuth.tsx");
  check(org.includes('manager: ["sales"]') && auth.includes('manager: ["sales"]'),"组织架构/成员授权下拉同管理线，主管只指派业务员");
  const ui=read("./app/components/ui.tsx");
  check(ui.includes("searchable ? triggerRef.current") && ui.includes("clearRadixOverlayResidue"),"普通下拉挂body+卸载清遮罩残留，弹窗内下拉不留遮罩");
}
// 下拉同时打开+遮罩残留（2026-12-25）：普通下拉挂body、长下拉挂弹窗内不在同一层，
// 先开普通再开长下拉会两个同时打开；单开注册表开一关其他，残留清理分段重试到全关。
{
  const ui=read("./app/components/ui.tsx");
  check(ui.includes("openSelectClosers") && ui.includes("closeOther !== closeSelf"),"下拉单开：开一个关其他，防两个同时打开");
  check(ui.includes("[0, 80, 250, 600, 1200]"),"遮罩残留清理分段重试，先关的被否决后仍能清掉");
  const topbar=read("./app/components/TopbarActions.tsx");
  check(topbar.includes("clearRadixOverlayResidue"),"顶栏下拉关闭也清遮罩残留");
}
// 财务角色整批（2026-12-25）：仪表盘不请求线索/商机、小工具销售页签隐藏、审批含单据
{
  const dash=read("./app/pages/Dashboard.tsx");
  check(dash.includes('isFinance ? Promise.resolve({ leads: [], total: 0 })') && dash.includes("待三方审批单据"),"财务仪表盘不请求线索/商机，KPI看订单/待审批");
  const layout=read("./app/modules/dashboard-layout.ts");
  check(!layout.includes('id: "feed", label: "最新动态", hint: "商机阶段变化与跟进记录，超过 5 条时每 5 秒轮换一条", minW: 4, roles: ["sales", "manager", "admin", "finance"'),"最新动态(商机)不对财务露");
  const misc=read("./app/pages/deep/MiscDeep.tsx");
  check(misc.includes("isSalesTeam") && misc.includes('activeTab === "packing"'),"小工具销售线页签财务隐藏，只留装箱");
  const appr=read("./app/pages/Approvals.tsx");
  check(appr.includes("status=pending_approval&page=1&pageSize=200"),"审批中心按待审状态取单据，不被默认50条截断报0");
  const shell=read("./app/components/Layout.tsx");
  check(shell.includes("单据三方审批不在通用审批任务里"),"侧栏审批角标含待审单据");
}
// 财务复验旧包+只读（2026-12-25）：开着的标签页跨部署每分钟自检入口包；
// 客户/供应商新建编辑认领对财务隐藏（白名单），客户页财务不请求商机。
{
  const chunk=read("./app/chunk-reload.ts");
  check(chunk.includes("setInterval(checkStale, 15_000)") && chunk.includes("hashchange") && chunk.includes("role=\"dialog\""),"旧标签页15秒+切页自检新包，弹窗开着不打断填写");
  const cust=read("./app/pages/Customers.tsx");
  check(cust.includes("canWriteCustomer") && cust.includes("isFinance ? Promise.resolve({ deals: [], events: [] })"),"财务客户只读且不请求商机");
  const sup=read("./app/pages/Suppliers.tsx");
  check(sup.includes('const canWrite = ["sales", "manager", "admin", "super_admin"]'),"供应商新建白名单，财务与未加载都不露");
  const detail=read("./app/components/CustomerDetail.tsx");
  check(detail.includes("!financeView && !c.ownerId") && detail.includes('currentRole !== "finance"'),"客户详情财务隐藏认领/编辑");
}
// 财务会话整批（2026-12-25）：缓存按 id:role 隔离防串数，仪表盘403不整页挂
{
  const qc=read("./app/query-cache.ts");
  check(qc.includes("setCacheIdentity") && qc.includes("scopedKey"),"useQuery缓存按会话身份隔离，切账号不串报表数字");
  const store=read("./app/store.tsx");
  check(store.includes("setCacheIdentity(`${me.id}:${me.role}`)"),"会话确认先定缓存身份再放行页面");
  const dash=read("./app/pages/Dashboard.tsx");
  check(dash.includes("emptyOn403"),"仪表盘线索/商机403按空处理，不整页加载失败");
}
// 财务收紧（2026-12-25 大哥定）：只看订单/单据/报表+记回款+投票，写入口隐藏
{
  const cust=read("./app/pages/Customers.tsx");
  check(cust.includes("!selectedId && canWriteCustomer"),"财务客户页不露导入导出");
  const orders=read("./app/pages/Orders.tsx");
  check(orders.includes("canWriteOrder") && orders.includes("回款记录："),"财务订单只读+记回款/回款记录，新建确认编辑隐藏");
  const reports=read("./app/pages/Reports.tsx");
  check(reports.includes('["manager", "admin", "super_admin"].includes(user?.role') && reports.includes('user?.role !== "finance"'),"财务报表不露导出与写备注");
  const docs=read("./app/pages/Documents.tsx");
  check(docs.includes("canWriteDoc") && docs.includes("财务只读：单据由销售制作送审"),"财务单据只读，新建编辑隐藏");
  const deep=read("./app/pages/deep/DocumentDeep.tsx");
  check(deep.includes("单据审批") && deep.includes("!isFinance && doc") && deep.includes("[], !isFinance"),"财务单据深水只留投票与历史，不请求商机/模板");
  const ship=read("./app/pages/Shipments.tsx");
  check(ship.includes("canWrite && (<>") && ship.includes("发货只读"),"财务发货只读，新建同步隐藏");
  const files=read("./app/pages/Files.tsx");
  check(files.includes("财务只读，可下载查单") && files.includes("canWrite && ("),"财务文件只读下载，上传回收站高级功能隐藏");
  const dash=read("./app/pages/Dashboard.tsx");
  check(dash.includes("financeCollections") && !dash.includes("见回款卡"),"财务仪表盘本月回款出真数，不支去看不存在的模块");
}
// 财务三小毛病（2026-12-25）：删视图不重置范围、漏斗随月份、审批备注草稿
{
  const sv=read("./app/components/SavedViews.tsx");
  check(sv.includes('if (activeId === view.id) setActiveId("default")') && !sv.includes("if (activeId === view.id) apply(null)"),"删正在用的视图只取消选中，不重置客户范围");
  const reports=read("./app/pages/Reports.tsx");
  check(reports.includes("切月份漏斗跟着变"),"报表漏斗标注按所选月末统计");
  const deep=read("./app/pages/deep/DocumentDeep.tsx");
  check(deep.includes("anywhere-doc-approval-note:") && deep.includes("approvalActionable") && deep.includes("还没送审（草稿），没有可投的票"),"审批备注草稿存本机、草稿单不露死输入框");
  check(deep.includes("财务只读查看，单据修改由销售完成"),"财务历史记录说明不支去编辑");
}
// 管理员整批（2026-12-25）：日报计划保存即刷新、恢复默认彻底、作废删除入口
{
  const dr=read("./app/pages/DailyReports.tsx");
  check(dr.includes("result.report") && dr.includes("q.setData") && dr.includes("/api/daily-reports/${encodeURIComponent(r.id)}"),"日报保存并进列表、本人/管理员可删");
  const pt=read("./app/pages/PlanTasks.tsx");
  check(pt.includes("saved.task") && pt.includes('setStatusFilter("all")'),"计划任务保存清筛选并进列表");
  const mc=read("./app/pages/ModuleConfig.tsx");
  check(mc.includes("resetVisibleDashboardLayout(layout, user?.role)") && mc.includes("setDraftZones(next.clock.zones)"),"恢复默认连仪表盘布局与世界时间草稿一起重置");
  const orders=read("./app/pages/Orders.tsx");
  check(orders.includes("voidOrder") && orders.includes("deleteOrder") && !orders.includes("删除说明"),"订单有作废/删除入口不再只有删除说明");
  const docs=read("./app/pages/Documents.tsx");
  check(docs.includes("voidDoc") && docs.includes("deleteDoc") && docs.includes("已作废"),"单据有作废/删除入口与已作废状态");
  const rem=read("./app/pages/Reminders.tsx");
  check(rem.includes("/api/reminders/${encodeURIComponent(r.id)}"),"提醒规则可删除");
}
// 订单作废即时刷新+客户改名同步（2026-12-25 复验残留）
{
  const orders=read("./app/pages/Orders.tsx");
  check(orders.includes('patchRow(o.id, { status: "cancelled" })') && orders.includes("dropRow(o.id)"),"订单作废/删除先并进列表，不等手动刷新");
  const store=read("./app/store.tsx");
  check(orders.includes("{ refetchOnMount: true }") && store.includes("options?.refetchOnMount"),"订单页进页自动刷新，不停缓存旧客户名");
}
// 验收缺陷 A/C（2026-12-30）：超管开关固定全开文案、下拉弹层不拉宽弹窗
{
  const ua = read("./app/pages/UiAccess.tsx");
  check(ua.includes("全部权限固定全开，开关不能关") && !ua.includes("页面上的开关还是原来的样子，可以重试"), "超管界面开通须明说固定全开，保存失败文案不许假承诺重试");
  check(ua.includes("超出预设") && ua.includes("beyondPreset") && !ua.includes("复制成自定义角色再开"), "预设超上限项须锁住明说，不许指自定义角色假路");
  const css = read("./app/app.css");
  check(css.includes("width: var(--radix-select-trigger-width)") && css.includes(".modal-body { padding: 14px 20px 20px; overflow-y: auto; overflow-x: hidden;"), "下拉弹层锁触发器宽、弹窗不横滚拉宽");
}
console.log(JSON.stringify({ ok: true, checked }, null, 2));
