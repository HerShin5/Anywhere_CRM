import assert from "node:assert/strict";
import {
  autoSearchConfigProblem,
  autoSearchConfigSchema,
  createAutoSearchConfig,
  createAutoSearchRun,
  getAutoSearchConfig,
  getAutoSearchRunStats,
  listAutoSearchRuns,
  setAutoSearchNextRunAt,
  updateAutoSearchConfig,
} from "./auto-search-service.js";
import {
  executeAutoSearchRun,
  isAutoSearchConfigDue,
  tickAutoSearchScheduler,
} from "./auto-search-executor.js";
import { getStore } from "./store.js";
import type { Lead, SessionUser, User } from "./types.js";

// ---------------------------------------------------------------------------
// 自动流 × 网页抓取爬虫（2026-12-24 大哥批准）：
// 规则可选爬虫源（网址/国家/CSS 选择器/隐身）、手动+定时触发、
// 公司+国家去重同步线索、流水线计数真实（已进线索=真同步数）。
// 全部内存测试数据，抓取走注入的假函数，不打外网、不连真实库。
// ---------------------------------------------------------------------------

let passed = 0;
function ok(condition: unknown, message: string) {
  assert.ok(condition, message);
  passed += 1;
}

const TEAM = "team_autoflow_scraper_test";
const user = {
  id: "u_autoflow_scraper",
  name: "爬虫测试",
  email: "scraper-test@example.com",
  role: "admin",
  teamId: TEAM,
  avatar: "ST",
  authVersion: 1,
} as SessionUser;

/* ---- 校验口径 ---- */
{
  const pureScraper = autoSearchConfigSchema.safeParse({
    name: "德国名录爬虫",
    sources: ["web_scraper"],
    scraper: { url: "https://example.com/directory", country: "德国", selectors: [{ name: "company", css: ".company-name" }], useStealth: true },
    scheduleEnabled: true,
    intervalHours: 24,
    autoSyncToCrm: true,
  });
  ok(pureScraper.success, "纯爬虫规则不用填行业/地区/关键词也应通过");

  ok(
    autoSearchConfigProblem({ sources: ["web_scraper"], scraper: { url: "", country: "德国", selectors: [], useStealth: false } })?.includes("目标网址"),
    "选爬虫没填网址应报缺网址"
  );
  ok(
    autoSearchConfigProblem({ sources: ["web_scraper"], scraper: { url: "https://example.com", country: "", selectors: [], useStealth: false } })?.includes("国家"),
    "选爬虫没填国家应报缺国家（去重用）"
  );
  ok(
    autoSearchConfigProblem({ sources: ["web_scraper"], scraper: { url: "ftp://example.com", country: "德国", selectors: [], useStealth: false } })?.includes("http"),
    "爬虫网址非 http/https 应拦"
  );
  ok(
    autoSearchConfigProblem({ sources: ["google_maps"], industry: "", regions: ["德国"], keywords: ["parts"] })?.includes("行业"),
    "选搜索源没填行业应拦"
  );
  const badSelector = autoSearchConfigSchema.safeParse({
    name: "坏选择器",
    sources: ["web_scraper"],
    scraper: { url: "https://example.com", country: "德国", selectors: [{ name: "company", css: ".a;evil" }], useStealth: false },
  });
  ok(!badSelector.success, "CSS 选择器带分号应拦");
}

/* ---- 建规则 + 定时判定 ---- */
const config = createAutoSearchConfig(
  autoSearchConfigSchema.parse({
    name: "德国名录爬虫",
    sources: ["web_scraper"],
    scraper: { url: "https://example.com/directory", country: "德国", selectors: [{ name: "company", css: ".company-name" }], useStealth: false },
    limitPerRun: 20,
    intervalHours: 24,
    scheduleEnabled: true,
    autoSyncToCrm: true,
  }),
  user
);
ok(config.nextRunAt && Date.parse(config.nextRunAt) > Date.now(), "勾定时建规则应排下次运行（一个间隔后，不立刻跑）");
ok(!isAutoSearchConfigDue(config, Date.now()), "没到期不应判定为到期");
ok(isAutoSearchConfigDue(config, Date.now() + 25 * 3_600_000), "过间隔应判定到期");
ok(
  !isAutoSearchConfigDue({ ...config, scheduleEnabled: false, nextRunAt: new Date(0).toISOString() }, Date.now()),
  "没勾定时的旧规则永不到期（上线调度不突然跑存量规则）"
);

/* ---- 执行：抓取→候选→去重→同步线索 ---- */
const store = getStore();
// 预置一条已存在线索：Gamma GmbH + 德国，抓到同名应去重。
store.leads.unshift({
  id: "lead_autoflow_preexisting",
  company: "Gamma GmbH",
  country: "德国",
  teamId: TEAM,
  ownerId: user.id,
} as Lead);

const fakeScrape = async () => ({
  url: "https://example.com/directory",
  title: "Directory",
  description: "",
  emails: [],
  phones: [],
  links: [],
  matches: {
    company: [
      { text: "Alpha Parts GmbH", href: "https://alpha.example.com", emails: ["sales@alpha.example.com"], phones: [] },
      { text: "Beta GmbH", href: "", emails: [], phones: ["+49 30 123456"] },
      { text: "Alpha Parts GmbH", href: "", emails: [], phones: [] },
      { text: "Gamma GmbH", href: "", emails: [], phones: [] },
    ],
  },
  durationMs: 1,
});

{
  const run = createAutoSearchRun(config.id, TEAM);
  const finished = await executeAutoSearchRun(config, run, user, { scrape: fakeScrape });
  ok(finished?.status === "completed", "爬虫运行应完成");
  ok(finished?.totalFound === 3, `抽出公司应 3 家（页内重名先去重），实际 ${finished?.totalFound}`);
  ok(finished?.newAdded === 2, `新增应 2（Gamma 已存在去重），实际 ${finished?.newAdded}`);
  ok(finished?.duplicatesSkipped === 1, `去重跳过应 1，实际 ${finished?.duplicatesSkipped}`);
  ok(finished?.sourceStats.web_scraper.found === 3 && finished?.sourceStats.web_scraper.added === 2, "分源账 web_scraper 应真实");
  const leads = store.leads.filter((l) => l.teamId === TEAM);
  ok(leads.length === 3, `线索应 3 条（预置1+新建2），实际 ${leads.length}`);
  const alpha = leads.find((l) => l.company === "Alpha Parts GmbH");
  ok(alpha?.country === "德国" && alpha?.email === "sales@alpha.example.com", "新线索带国家与邮箱");
  ok(alpha?.sourceChannel === "scrapling", "线索来源 channel 与手动抓取同口径 scrapling");
}

{
  // 第二次跑同一页面：三家全已存在，全部去重，不重复建线索。
  const run = createAutoSearchRun(config.id, TEAM);
  const finished = await executeAutoSearchRun(config, run, user, { scrape: fakeScrape });
  ok(finished?.newAdded === 0 && finished?.duplicatesSkipped === 3, "复跑应全部去重");
  ok(store.leads.filter((l) => l.teamId === TEAM).length === 3, "复跑不重复建线索");
}

/* ---- 流水线计数真实 ---- */
{
  const stats = getAutoSearchRunStats(TEAM);
  ok(stats.totalRuns === 2, `累计运行应 2，实际 ${stats.totalRuns}`);
  ok(stats.totalFound === 6, `找到候选应 6，实际 ${stats.totalFound}`);
  ok(stats.totalSynced === 2, `已进线索应是真同步的 2（不是候选新增），实际 ${stats.totalSynced}`);
  ok(stats.totalDuplicates === 4, `去重跳过应 4（1+3），实际 ${stats.totalDuplicates}`);
  ok(stats.totalCandidates === 6, `候选池应 6 条，实际 ${stats.totalCandidates}`);
}

/* ---- 定时 tick：主人不可用跳过并顺延；主人可用到期真触发 ---- */
{
  setAutoSearchNextRunAt(config.id, new Date(Date.now() - 1000).toISOString());
  const triggered = await tickAutoSearchScheduler();
  ok(triggered === 0, "主人账号不在用户表时定时应跳过不跑");
  const after = getAutoSearchConfig(config.id, TEAM);
  ok(after?.nextRunAt && Date.parse(after.nextRunAt) > Date.now(), "跳过后应顺延一个间隔");

  // 把主人补进用户表，再到期：tick 应真触发一次运行（假抓取注入不了 tick，
  // 用 linkedin 未接源规则验证触发与收尾，不打外网）。
  store.users.push({
    id: user.id, name: user.name, email: user.email, password: "x",
    role: "admin", teamId: TEAM, avatar: "ST", status: "active", authVersion: 1,
  } as User);
  const tickConfig = createAutoSearchConfig(
    autoSearchConfigSchema.parse({
      name: "定时触发验证",
      industry: "parts", regions: ["德国"], keywords: ["distributor"],
      sources: ["linkedin"], intervalHours: 1, scheduleEnabled: true, autoSyncToCrm: false,
    }),
    user
  );
  setAutoSearchNextRunAt(tickConfig.id, new Date(Date.now() - 1000).toISOString());
  const triggered2 = await tickAutoSearchScheduler();
  ok(triggered2 === 1, `到期规则应被定时触发 1 次，实际 ${triggered2}`);
  // 等后台执行收尾（未接源应 failed 并注明，不假装成功）
  for (let i = 0; i < 50; i += 1) {
    const runs = listAutoSearchRuns(tickConfig.id, TEAM, 5);
    if (runs[0] && runs[0].status !== "running") break;
    await new Promise((r) => setTimeout(r, 20));
  }
  const runs = listAutoSearchRuns(tickConfig.id, TEAM, 5);
  ok(runs.length === 1 && runs[0].status === "failed", "定时触发的运行应收尾（未接源如实 failed）");
  const afterTick = getAutoSearchConfig(tickConfig.id, TEAM);
  ok(afterTick?.nextRunAt && Date.parse(afterTick.nextRunAt) > Date.now(), "定时跑完下次应顺延");
}

/* ---- 编辑：清爬虫配置 + 关定时 ---- */
{
  const updated = updateAutoSearchConfig(config.id, {
    sources: ["linkedin"], industry: "parts", regions: ["德国"], keywords: ["distributor"],
    scraper: null, scheduleEnabled: false,
  }, TEAM);
  ok(updated?.scraper === undefined, "编辑传 scraper=null 应清掉爬虫配置");
  ok(updated?.nextRunAt === undefined, "关定时应清掉下次运行时间");
}


/* ---- 五件工具：Exa 源 + 邮箱验证闸 + Crawl4AI 引擎（注入假函数） ---- */
{
  const exaConfig = createAutoSearchConfig(autoSearchConfigSchema.parse({
    name: "Exa测试", industry: "parts", regions: ["德国"], keywords: ["distributor"],
    sources: ["exa"], autoSyncToCrm: true,
  }), user);
  const exaRun = createAutoSearchRun(exaConfig.id, TEAM);
  const exaDone = await executeAutoSearchRun(exaConfig, exaRun, user, {
    exa: async () => [{ title: "Exa GmbH | Parts", url: "https://exa-test.example.de", summary: "" }],
  });
  ok(exaDone?.status === "completed" && exaDone.newAdded === 1, "Exa 源应入候选并同步线索");
  ok(exaDone?.sourceStats.exa.added === 1, "Exa 分源账应记 added=1");

  const verifyConfig = createAutoSearchConfig(autoSearchConfigSchema.parse({
    name: "验证闸测试", sources: ["web_scraper"], verifyEmails: true, autoSyncToCrm: true,
    scraper: { url: "https://example.com/list", country: "法国", selectors: [], useStealth: false, engine: "crawl4ai" },
  }), user);
  const vRun = createAutoSearchRun(verifyConfig.id, TEAM);
  const vDone = await executeAutoSearchRun(verifyConfig, vRun, user, {
    crawl4ai: async (url) => ({
      url, title: "Bad Mail Co", description: "", emails: ["bad@invalid.example"],
      phones: [], links: [], matches: {}, durationMs: 1,
    }),
    verify: async () => ({ status: "invalid" as const, detail: "test" }),
  });
  ok(vDone?.newAdded === 0 && vDone.duplicatesSkipped === 1, "邮箱 invalid 应挡同步进线索");
}

console.log(`autoflow-scraper-test: ${passed} 项全过（爬虫源校验/去重同步/真实计数/定时触发）`);
