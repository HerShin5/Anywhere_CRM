import assert from "node:assert/strict";
import {
  buildStewardSystemPrompt,
  executeStewardQuery,
  getStewardPrompt,
  resetStewardPrompt,
  setStewardPrompt,
  stewardChatReply,
  stewardLastListedCustomers,
  stewardLocalIntent,
  stewardRiskForIntent,
  stewardSmallTalkReply,
  stewardTodayContext,
  stewardConfirmFields,
  stewardDateReply,
  stewardSanitizeHistoryDate,
  stewardProductKeyword,
  executeStewardMutation,
  DEFAULT_STEWARD_PROMPT,
  STEWARD_CHAT_FALLBACK,
} from "./ai-steward-service.js";
import { exaApiKeyForTeam, exaCredentialContext, exaKeySourceForTeam, getAiStewardConfig, getAiStewardConfigs } from "./server-core.js";
import { encryptProviderConfiguration } from "./credential-security.js";
import { stewardProposalFromTool } from "./ai-steward-agent.js";
import { getStore } from "./store.js";

// 2026-12-23 大哥实测：模型慢被前端 30 秒掐断；「需要确认」却没有确认卡。
// 风险以意图为准：写操作必确认（必有令牌）、删除必危险、聊天/查询必安全。
assert.equal(stewardRiskForIntent("create_followup"), "confirm");
assert.equal(stewardRiskForIntent("create_customer"), "confirm");
assert.equal(stewardRiskForIntent("update_customer"), "confirm");
assert.equal(stewardRiskForIntent("send_email"), "confirm");
assert.equal(stewardRiskForIntent("delete_customer"), "dangerous");
assert.equal(stewardRiskForIntent("chat"), "safe");
assert.equal(stewardRiskForIntent("unknown"), "safe");
assert.equal(stewardRiskForIntent("query_customers"), "safe");
assert.equal(stewardRiskForIntent("create_todo"), "confirm");
assert.equal(stewardRiskForIntent("update_deal_stage"), "confirm");
assert.equal(stewardRiskForIntent("query_todos"), "safe");
assert.equal(stewardRiskForIntent("query_orders"), "safe");
for (const w of ["query_todos", "query_orders", "create_todo", "update_deal_stage", "不编数据", "丢单必须带 reason"]) {
  assert.ok(DEFAULT_STEWARD_PROMPT.includes(w), `默认提示词须含 ${w}`);
}

const ctx = {
  getCustomers: async () => [],
  getLeads: async () => [],
  getDeals: async () => [],
  getFollowups: async () => [],
  getTodos: async () => [{ title: "跟进安师大", dueAt: "2026-12-24", done: false }],
  getOrders: async () => [{ orderNo: "AW-SO-1", customerName: "安师大", status: "confirmed", currency: "USD", amount: 100 }],
  getProducts: async (f: Record<string, unknown>) => f["keyword"] === "轮毂"
    ? [{ nameZh: "轮毂", model: "WH-17", price: 88, currency: "USD", unit: "对", moq: 100 }]
    : [],
  getStats: async () => ({ totalCustomers: 3, totalLeads: 0, totalDeals: 1, totalDealAmount: 213123, wonDeals: 0, totalOrders: 0, openTodos: 6 }),
};
// 2026-12-23 大哥发「哈喽」：纯问候本地固定回复，不经模型、不回推理。
assert.ok(stewardSmallTalkReply("哈喽")?.startsWith("你好，我在"));
assert.ok(stewardSmallTalkReply("你好！")?.startsWith("你好，我在"));
assert.ok(stewardSmallTalkReply("hello")?.startsWith("你好，我在"));
assert.equal(stewardSmallTalkReply("谢谢"), "不客气，有事直接说就行。");
assert.equal(stewardSmallTalkReply("帮我找一下上周联系过的客户"), null);
assert.equal(stewardSmallTalkReply("你好，帮我查客户"), null, "带业务的句子不许走问候快路");

// chat 只认 reply：explanation 里的内部判断永不外发。
const leaked = await executeStewardQuery(
  {
    intent: "chat", confidence: 1, params: {}, riskLevel: "safe",
    explanation: "用户打招呼，属于普通聊天，无需操作 CRM",
  },
  ctx,
);
assert.equal(leaked.summary, STEWARD_CHAT_FALLBACK);
assert.ok(!/用户|判断|普通聊天/.test(leaked.summary), "内部判断不许泄漏到回复");
const metaReply = stewardChatReply({
  intent: "chat", confidence: 1, params: {}, riskLevel: "safe",
  explanation: "", reply: "判断为普通聊天，用户只是打招呼",
});
assert.equal(metaReply, STEWARD_CHAT_FALLBACK, "reply 带分析口吻也要换固定问候");
const chat = await executeStewardQuery(
  { intent: "chat", confidence: 1, params: {}, riskLevel: "safe", explanation: "内部说明", reply: "正常，我在。" },
  ctx,
);
assert.equal(chat.summary, "正常，我在。");
const unknown = await executeStewardQuery(
  { intent: "unknown", confidence: 0, params: {}, riskLevel: "safe", explanation: "" },
  ctx,
);
assert.ok(!unknown.summary.includes("需要确认"), "未知意图不许假装有确认卡");
// 提示词可改且真生效：自定义进系统提示词，固定契约后缀改不掉；恢复默认回原样。
assert.equal(getStewardPrompt("team-test").prompt, DEFAULT_STEWARD_PROMPT);
setStewardPrompt("team-test", "你是测试管家，只用一句话回复。", "u_admin");
assert.equal(getStewardPrompt("team-test").isCustom, true);
const built = buildStewardSystemPrompt("team-test");
assert.ok(built.startsWith("你是测试管家"), "保存的提示词必须进实际系统提示词");
assert.ok(built.includes('"intent"') && built.includes("explanation 是内部判断"), "固定契约后缀必须保留");
assert.equal(getStewardPrompt("team-other").isCustom, false, "提示词按团队隔离");
resetStewardPrompt("team-test");
assert.equal(getStewardPrompt("team-test").prompt, DEFAULT_STEWARD_PROMPT);
const todos = await executeStewardQuery({ intent: "query_todos", confidence: 1, params: {}, riskLevel: "safe", explanation: "" }, ctx);
assert.ok(todos.summary.includes("跟进安师大"), "查待办须列具体条目");
const orders = await executeStewardQuery({ intent: "query_orders", confidence: 1, params: {}, riskLevel: "safe", explanation: "" }, ctx);
assert.ok(orders.summary.includes("AW-SO-1"), "查订单须列具体条目");
const stats = await executeStewardQuery({ intent: "query_stats", confidence: 1, params: {}, riskLevel: "safe", explanation: "" }, ctx);
assert.ok(stats.summary.includes("客户 3 个") && stats.summary.includes("未完成待办 6 项"), "报表须列具体数字");
// 2026-12-25 大哥截图：超管已配模型，公司管理员仍显未配置。
// AI 管家其他角色自动用超管模型；别团队超管的配置不串过来。
{
  const store = getStore();
  const usersBefore = store.users.length;
  const configsBefore = store.aiModelConfigs.length;
  const mkUser = (id: string, role: never, teamId: string) => ({
    id, name: id, email: `${id}@example.test`, password: "x", role, teamId,
    avatar: "T", status: "active" as const, authVersion: 1,
  });
  const mkConfig = (id: string, ownerId: string, teamId: string, updatedAt: string) => ({
    id, provider: "deepseek", protocol: "openai-compatible" as const, name: id,
    baseUrl: "https://example.test/v1", model: id, apiKey: "test-key", enabled: true,
    temperature: 0.1, useLeadFinder: true, useWebsiteParse: true, useScoring: true,
    useEmailDraft: true, useExam: false, ownerId, teamId, updatedAt,
  });
  store.users.push(
    mkUser("u_super_steward", "super_admin" as never, "team-steward"),
    mkUser("u_super_other_team", "super_admin" as never, "team-other"),
    mkUser("u_admin_steward", "admin" as never, "team-steward"),
  );
  store.aiModelConfigs.push(
    mkConfig("cfg-other-team", "u_super_other_team", "team-other", "2026-12-25T12:00:00.000Z"),
    mkConfig("cfg-super", "u_super_steward", "team-steward", "2026-12-25T11:00:00.000Z"),
    mkConfig("cfg-admin-own", "u_admin_steward", "team-steward", "2026-12-25T13:00:00.000Z"),
  );
  const asSession = (id: string, role: never, teamId: string) => ({
    id, name: id, email: `${id}@example.test`, role, teamId, avatar: "T", authVersion: 1,
  });
  assert.equal(
    getAiStewardConfig(asSession("u_admin_steward", "admin" as never, "team-steward"))?.id,
    "cfg-super",
    "公司管理员应自动用超管模型，不看本人旧配置",
  );
  assert.equal(
    getAiStewardConfig(asSession("u_sales_steward", "sales" as never, "team-steward"))?.id,
    "cfg-super",
    "业务员应自动用超管模型",
  );
  assert.deepEqual(
    getAiStewardConfigs(asSession("u_admin_steward", "admin" as never, "team-steward")).map((item) => item.id),
    ["cfg-super"],
    "管家配置列表只含本团队超管配置，供 404 时逐个兜底",
  );
  assert.equal(
    getAiStewardConfig(asSession("u_sales_nowhere", "sales" as never, "team-nowhere")),
    null,
    "别团队超管模型不许串过来",
  );
  store.users.length = usersBefore;
  store.aiModelConfigs.length = configsBefore;
}
// 2027-01-02 大哥截图三连蠢：产品价格/紧急客户/指代这三个客户，本地直达不靠模型。
{
  const price = stewardLocalIntent("对了，我们的轮毂多少钱一对？");
  assert.equal(price?.intent, "query_products");
  assert.equal(price?.params["keyword"], "轮毂");
  const prod = await executeStewardQuery(price!, ctx);
  assert.ok(prod.summary.includes("USD 88/对"), "产品价格须直接报出来");
  const noProd = await executeStewardQuery({ intent: "query_products", confidence: 1, params: { keyword: "不存在的产品" }, riskLevel: "safe", explanation: "" }, ctx);
  assert.ok(noProd.summary.includes("没找到") && noProd.summary.includes("还没录入"), "产品没录入须如实说，不许指去产品页");
  assert.equal(stewardLocalIntent("有没有紧急的客户？")?.params["urgent"], true);
  assert.equal(stewardLocalIntent("有没有客户需要我急需解决的？")?.params["urgent"], true);
  assert.equal(stewardLocalIntent("新建一个紧急客户"), null, "写操作不许走紧急查询快路");
  const history = [
    { role: "user" as const, content: "那你帮我看看我有哪些客户需要处理", timestamp: "" },
    { role: "assistant" as const, content: "找到 3 个客户：\n1. 甲公司 · 张三 · 询盘 · 中国\n2. 乙公司 · HerShin5 · 询盘 · 未知\n3. 丙公司 · HerShin5 · 询盘 · 未知", timestamp: "" },
  ];
  assert.deepEqual(stewardLastListedCustomers(history), ["甲公司", "乙公司", "丙公司"]);
  const ref = stewardLocalIntent("我知道啊，这三个客户有没有成交呢？", history);
  assert.equal(ref?.intent, "query_customers");
  assert.equal(ref?.params["names"], "甲公司|乙公司|丙公司");
  assert.equal(ref?.params["check"], "won");
  assert.equal(stewardLocalIntent("这三个客户有没有成交呢？", []), null, "上文没名单才交给模型");
  // 2027-01-02 实测误截：复合/分析/WhatsApp 问题与时间词不许走本地快路。
  assert.equal(stewardLocalIntent("这个月成交了多少？", history), null, "这个月不是指代名单");
  assert.equal(stewardLocalIntent("请先复述刚才的代号；再分析WhatsApp待回复客户，怎么促进成交？", history), null, "复合分析问题交给工具循环");
  assert.equal(stewardLocalIntent("WhatsApp待回复客户有几位？", history), null, "WhatsApp待回复走 whatsapp_pending 工具");
  assert.equal(stewardLocalIntent("给3条推进在途商机签单的建议，简短。", history), null, "建议类交给模型综合");
  assert.ok(buildStewardSystemPrompt("team-other").includes("query_products"), "固定契约须含产品查询，自定义提示词改不掉");
}
// Vercel AI SDK 工具循环：写工具只提案转确认卡，绝不直接执行；风险以意图为准。
{
  const p1 = stewardProposalFromTool("propose_create_followup", { customerId: "c1", customerName: "甲公司", content: "明天跟进" });
  assert.equal(p1?.intent, "create_followup");
  assert.equal(p1?.riskLevel, "confirm");
  assert.ok(p1?.explanation.includes("甲公司"));
  const p2 = stewardProposalFromTool("propose_delete_customer", { customerId: "c1" });
  assert.equal(p2?.riskLevel, "dangerous");
  assert.equal(stewardProposalFromTool("search_customers", {}), null, "只读工具不许变成写提案");
  const p3 = stewardProposalFromTool("propose_update_deal_stage", { dealId: "d1", title: "安师大", stage: "丢单", reason: "价格" });
  assert.equal(p3?.params["reason"], "价格");
}
// 2027-01-02 大哥截图：管家拿最新待办/WhatsApp 时间戳猜「今天是 2026-12-19」。
// 系统必须注入北京时间今天，并明令禁止靠业务数据推测日期（自定义提示词也改不掉）。
{
  // UTC 2027-01-01 16:30 = 北京时间 2027-01-02 00:30（周六），上海已跨天、UTC 还没。
  const ctx = stewardTodayContext(new Date("2027-01-01T16:30:00.000Z"));
  assert.ok(ctx.includes("北京时间（Asia/Shanghai）2027-01-02"), "注入的须是北京时间今天，不是 UTC 日期");
  assert.ok(ctx.includes("星期六") && ctx.includes("00:30"), "须带星期与北京时间时刻");
  assert.ok(ctx.includes("明天是 2027-01-03") && ctx.includes("后天是 2027-01-04"), "明天/后天须预先算好给模型");
  assert.ok(ctx.includes("禁止根据") && ctx.includes("推测今天日期"), "须明令禁止靠业务时间戳猜日期");
  assert.ok(ctx.includes("唯一可信"), "注入日期须标明唯一可信");
  const builtWithDate = buildStewardSystemPrompt("team-other", new Date("2027-01-01T16:30:00.000Z"));
  assert.ok(builtWithDate.includes("今天是 2027-01-02"), "旧意图解析的系统提示词必须带注入日期");
  assert.ok(builtWithDate.includes("禁止根据"), "固定契约须含禁止猜日期，自定义提示词改不掉");
}
{
  assert.ok(stewardSmallTalkReply("你是啥模型？")?.includes("不展示具体模型名"));
  assert.ok(stewardSmallTalkReply("你昨天吃了啥？")?.includes("不吃饭"));
  assert.equal(stewardLocalIntent("轮毂报价")?.intent, "query_products");
  assert.equal(stewardLocalIntent("产品库有哪些产品")?.intent, "query_products");
  assert.equal(stewardLocalIntent("记住代号蓝鲸42"), null, "记住代号不许误判产品");
  assert.deepEqual(stewardConfirmFields({intent:"create_todo",confidence:1,params:{title:"跟进",dueAt:"2027-01-03 09:00",customerId:"secret-id"},riskLevel:"confirm",explanation:""}),[{label:"标题",value:"跟进"},{label:"到期时间",value:"2027-01-03 09:00"}]);
}
{
  // 复验未过三件：日期本地直答+历史污染清洗、产品总数问句、确认卡备注
  assert.ok(stewardDateReply("今天是几月几号？", new Date("2027-01-02T09:00:00Z"))?.includes("2027-01-02"));
  assert.ok(stewardDateReply("明天是几号？", new Date("2027-01-02T09:00:00Z"))?.includes("2027-01-03"));
  assert.ok(stewardSanitizeHistoryDate("今天是 2026-12-19", new Date("2027-01-02T09:00:00Z")).includes("2027-01-02"));
  assert.deepEqual(stewardLocalIntent("系统里产品一共有多少个，分别叫什么，价格多少？")?.params, {}, "产品总数问句不许把整句当产品名");
  assert.equal(stewardLocalIntent("产品一共有多少个？")?.intent, "query_products");
  assert.deepEqual(stewardLocalIntent("有哪些产品")?.params, {});
  assert.equal(stewardLocalIntent("轮毂多少钱一对")?.params["keyword"], "轮毂");
  assert.deepEqual(
    stewardConfirmFields({intent:"create_customer",confidence:1,params:{company:"测试公司",country:"德国",remark:"备注XYZ"},riskLevel:"confirm",explanation:""}),
    [{label:"公司",value:"测试公司"},{label:"国家",value:"德国"},{label:"备注",value:"备注XYZ"}]);
  assert.ok(stewardConfirmFields({intent:"create_todo",confidence:1,params:{title:"跟进",remark:"带样品"},riskLevel:"confirm",explanation:""}).some((f)=>f.label==="备注"&&f.value==="带样品"));
}
{
  // 产品问句续修：变体问法本地直达 + 模型把整句塞进 keyword 服务端兜底剥空
  for (const q of [
    "产品有多少？", "我们有多少产品？", "产品库里有什么？", "咱们卖什么产品？",
    "产品清单发我", "看看产品", "产品价格表", "所有产品列出来",
    "产品总共有几款？", "一共有多少产品？", "我们的产品有哪些，多少钱？",
    "产品库现在录了几个？", "帮我看看咱们的产品", "产品信息",
  ]) {
    const hit = stewardLocalIntent(q);
    assert.equal(hit?.intent, "query_products", `产品问句须直达：${q}`);
    assert.deepEqual(hit?.params, {}, `产品总数/名单问句 keyword 须为空：${q}`);
  }
  assert.equal(stewardProductKeyword("系统里产品一共有多少个，分别叫什么，价格多少？"), "");
  // 复验原句：列出名称和价格、没有的标出来，残词不许当产品名
  assert.deepEqual(stewardLocalIntent("系统里产品一共有多少个，列出名称和价格，没有的标出来")?.params, {});
  assert.equal(stewardProductKeyword("列出名称和价格，没有的标出来"), "");
  assert.deepEqual(stewardLocalIntent("列出所有产品的名称和价格")?.params, {});
  assert.equal(stewardLocalIntent("列出轮毂的价格")?.params["keyword"], "轮毂");
  assert.equal(stewardProductKeyword("轮毂多少钱一对"), "轮毂");
  assert.equal(stewardProductKeyword("轮毂"), "轮毂");
  assert.equal(stewardLocalIntent("给客户推荐什么产品"), null, "推荐类交给工具循环");
}
{
  const allCtx = {
    ...ctx,
    getProducts: async (f: Record<string, unknown>) => f["keyword"]
      ? { total: 0, items: [] }
      : { total: 2, items: [
          { nameZh: "轮毂", model: "WH-17", price: 88, currency: "USD", unit: "对" },
          { nameZh: "轮胎", model: "T-1", price: 50, currency: "USD", unit: "个" },
        ] },
  };
  const whole = await executeStewardQuery(
    { intent: "query_products", confidence: 1, params: { keyword: "系统里产品一共有多少个，分别叫什么，价格多少？" }, riskLevel: "safe", explanation: "" },
    allCtx);
  assert.ok(whole.summary.includes("一共 2 个产品") && whole.summary.includes("轮毂") && whole.summary.includes("轮胎"),
    "整句进 keyword 须剥空查全部并报总数名单");
  assert.ok(!whole.summary.includes("没找到"), "不许再报没找到整句");
  const listed = await executeStewardQuery(
    { intent: "query_products", confidence: 1, params: { keyword: "系统里产品一共有多少个，列出名称和价格，没有的标出来" }, riskLevel: "safe", explanation: "" },
    allCtx);
  assert.ok(listed.summary.includes("一共 2 个产品") && listed.summary.includes("USD 88"), "列出名称和价格须查全部带价");
}
{
  // 完善批次：新写工具只提案不执行、风险一律 confirm、确认卡字段齐全
  for (const [toolName, input] of [
    ["propose_send_whatsapp", { customerId: "c1", customerName: "甲公司", body: "Hello" }],
    ["propose_create_order", { customerId: "c1", customerName: "甲公司", amount: "1000", currency: "USD" }],
    ["propose_record_payment", { orderNo: "AW-SO-1", amount: "300", kind: "deposit" }],
    ["propose_create_shipment", { customerName: "甲公司", courier: "DHL", trackingCode: "T1" }],
    ["propose_create_document_draft", { docType: "PI", customerId: "c1", product: "轮毂", quantity: "10", unitPrice: "88" }],
    ["propose_create_lead", { company: "乙公司", country: "德国", website: "https://example.com" }],
    ["propose_create_knowledge_draft", { title: "公司卖点", summary: "摘要", content: "正文内容足够长" }],
  ] as const) {
    const proposal = stewardProposalFromTool(toolName, { ...input });
    assert.ok(proposal, `${toolName} 须能提案`);
    assert.equal(proposal!.riskLevel, "confirm", `${toolName} 必须确认卡`);
    assert.ok(stewardConfirmFields(proposal!).length >= 2, `${toolName} 确认卡字段须齐全`);
  }
  // WhatsApp 空正文执行层拦截（不套默认模板真发）
  await assert.rejects(
    executeStewardMutation(
      { intent: "send_whatsapp", confidence: 1, params: { customerId: "c1", body: " " }, riskLevel: "confirm", explanation: "" },
      { id: "u1", teamId: "t1", role: "super_admin" } as never,
      { sendWhatsApp: async () => ({ summary: "不应执行", data: null }) } as never),
    /正文不能为空/);
}
{
  // Exa Key 页面配置：加密存团队设置、页面优先于环境变量、来源只报 page/env 不回显密钥
  const store = getStore();
  const prevEnv = process.env.EXA_API_KEY;
  process.env.EXA_API_KEY = "env-test-key";
  try {
    assert.equal(exaApiKeyForTeam("exa-team-x"), "env-test-key");
    assert.equal(exaKeySourceForTeam("exa-team-x"), "env");
    store.teamSystemSettings.push({
      teamId: "exa-team-x", requireDocumentExcelApproval: false, productCategories: [],
      exaApiKeyEncrypted: encryptProviderConfiguration(exaCredentialContext("exa-team-x"), { apiKey: "page-test-key", baseUrl: "" }),
      updatedBy: "u1", updatedAt: new Date().toISOString(),
    });
    assert.equal(exaApiKeyForTeam("exa-team-x"), "page-test-key", "页面保存的 Key 优先");
    assert.equal(exaKeySourceForTeam("exa-team-x"), "page");
    assert.notEqual(store.teamSystemSettings.at(-1)!.exaApiKeyEncrypted, "page-test-key", "库里不能存明文");
  } finally {
    store.teamSystemSettings.splice(store.teamSystemSettings.findIndex((s) => s.teamId === "exa-team-x"), 1);
    if (prevEnv === undefined) delete process.env.EXA_API_KEY; else process.env.EXA_API_KEY = prevEnv;
  }
}
console.log("ai-steward-test ok");
