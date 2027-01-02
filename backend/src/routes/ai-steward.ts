/**
 * AI 管家 "大内总管" API 路由
 *
 * 第三批功能 - CRM 完善 (Batch 3)
 * 参考 Kevin 视频 #28、#27：大内总管上线、AI 管家自然语言操作
 *
 * API：
 * - POST /api/ai-steward/chat - 发送自然语言指令
 * - POST /api/ai-steward/confirm - 确认/取消危险操作
 * - GET /api/ai-steward/executions - 执行历史
 * - GET /api/ai-steward/executions/:id - 执行详情
 * - GET /api/ai-steward/conversation - 获取当前对话
 *
 * 安全：
 * - 所有接口 requireAuth
 * - 所有查询按 teamId 隔离
 * - 危险操作必须二次确认（confirmToken，10 分钟过期）
 * - AI 提示词注入防护（输入转义 + 长度上限）
 */

import type { Express } from "express";
import { randomIdSuffix } from "../ids.js";
import { requireAuth } from "../auth.js";
import { asyncRoute, createDealEvent, getAiStewardConfig, getWhatsAppMessagesForSteward, getWhatsAppPendingForSteward, sendOutboundEmail } from "../server-core.js";
import { entityDuplicateKey } from "../entity-duplicates.js";
import { getStore } from "../store.js";
import type { Customer } from "../types.js";
import {
  stewardChatSchema,
  stewardConfirmSchema,
  parseStewardIntent,
  executeStewardQuery,
  executeStewardMutation,
  createStewardExecution,
  getStewardExecution,
  getPendingConfirm,
  consumePendingConfirm,
  listStewardExecutions,
  getOrCreateConversation,
  clearStewardConversation,
  addStewardMessage,
  updateStewardWorkingState,
  stewardLocalIntent,
  stewardSmallTalkReply,
  updateStewardExecution,
  getStewardPrompt,
  setStewardPrompt,
  resetStewardPrompt,
  DEFAULT_STEWARD_PROMPT,
  type StewardMutationContext,
  type StewardQueryContext,
} from "../ai-steward-service.js";
import { runStewardAgent } from "../ai-steward-agent.js";

export function registerAiStewardRoutes(app: Express): void {
  // 开通状态探活：前端进页先问清模型配没配，没配就标未开通并禁用输入，
  // 不等用户发了消息才报错假装能用。只回布尔，不回任何凭证内容。
  app.get("/api/ai-steward/status", requireAuth, (req, res) => {
    const config = getAiStewardConfig(req.user!);
    const configured = Boolean(config?.enabled && config.apiKey && config.baseUrl && config.model);
    res.json({ configured });
  });

  // 管家提示词：只能 super_admin 看和改，其他用户一律 403 且不回任何提示词内容。
  const requireSuperAdmin = (req: { user?: { role?: string } }, res: { status: (code: number) => { json: (body: unknown) => void } }): boolean => {
    if (req.user?.role === "super_admin") return true;
    res.status(403).json({ ok: false, message: "无权查看或修改 AI 管家提示词" });
    return false;
  };

  app.get("/api/ai-steward/prompt", requireAuth, (req, res) => {
    if (!requireSuperAdmin(req, res)) return;
    res.json({ ok: true, ...getStewardPrompt(req.user!.teamId), defaultPrompt: DEFAULT_STEWARD_PROMPT });
  });

  app.put("/api/ai-steward/prompt", requireAuth, (req, res) => {
    if (!requireSuperAdmin(req, res)) return;
    const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
    if (prompt.length < 10 || prompt.length > 8000) {
      res.status(400).json({ ok: false, message: "提示词长度需在 10–8000 字之间" });
      return;
    }
    const saved = setStewardPrompt(req.user!.teamId, prompt, req.user!.id);
    res.json({ ok: true, ...saved, defaultPrompt: DEFAULT_STEWARD_PROMPT, message: "提示词已保存，下一次对话立即生效" });
  });

  app.delete("/api/ai-steward/prompt", requireAuth, (req, res) => {
    if (!requireSuperAdmin(req, res)) return;
    const reset = resetStewardPrompt(req.user!.teamId);
    res.json({ ok: true, ...reset, defaultPrompt: DEFAULT_STEWARD_PROMPT, message: "已恢复默认提示词" });
  });

  // 发送自然语言指令
  app.post("/api/ai-steward/chat", requireAuth, asyncRoute(async (req, res) => {
    const parsed = stewardChatSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, message: "请检查「指令内容」：不能为空，最长 2000 字。", field: "message", errors: parsed.error.issues });
      return;
    }

    const user = req.user!;
    const { message } = parsed.data;

    // 获取或创建对话；历史先取快照再加本句，供指代解析（这三个客户/他们）。
    const conv = getOrCreateConversation(user);
    const history = [...conv.messages];
    addStewardMessage(conv.id, "user", message);

    const store = getStore();
    const teamId = user.teamId;
    const ownOnly = user.role === "sales";
    const scoped = <T extends { teamId: string; ownerId?: string }>(list: T[]): T[] =>
      list.filter((x) => x.teamId === teamId && (!ownOnly || x.ownerId === user.id));
    const ownerNameOf = (ownerId?: string) => store.users.find((u) => u.id === ownerId)?.name || "";
    const withOwner = <T extends {ownerId?: string}>(row:T) => ({...row, ownerName: ownerNameOf(row.ownerId)});
    const queryCtx: StewardQueryContext = {
  getCustomers: async (filters) => {
    let list = scoped(store.customers);
    const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
    const dateOf = (v?: string) => (v ?? "").match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? "";
    // 指代上文名单（names 用 | 连接）：逐个对上并核成交/订单。
    const namesRaw = typeof filters["names"] === "string" ? filters["names"] : "";
    if (namesRaw) {
      const names = namesRaw.split("|").map((s) => s.trim()).filter(Boolean);
      const matched = names.flatMap((n) => list.filter((c) => c.company === n || c.company?.includes(n) || n.includes(c.company)));
      const unique = [...new Map(matched.map((c) => [c.id, c])).values()];
      if (filters["check"] === "won") {
        return unique.map((c) => {
          const deals = store.deals.filter((d) => d.teamId === teamId && d.customerId === c.id);
          const won = deals.filter((d) => d.stage === "成交");
          const orders = store.orders.filter((o) => o.teamId === teamId && o.customerId === c.id && !o.cancelledAt);
          const wonInfo = won.length || orders.length || c.wonAt
            ? `已成交${won.length ? `（商机 ${won.map((d) => `${d.currency} ${d.amount}`).join("、")}）` : ""}${orders.length ? `，订单 ${orders.length} 笔` : ""}`
            : `还没成交${deals.length ? `（在途商机 ${deals.filter((d) => d.stage !== "丢单").length} 个）` : "（暂无商机）"}`;
          return { ...withOwner(c), wonInfo };
        });
      }
      return unique.slice(0, 20).map(withOwner);
    }
    // 紧急客户：没有「紧急」标记，按逾期待办/逾期跟进/长期未跟进/商机下一步逾期推断排序。
    if (filters["urgent"]) {
      const scored = list.map((c) => {
        const reasons: string[] = [];
        let score = 0;
        const overdueTodos = store.todos.filter((t) => t.teamId === teamId && !t.done
          && (t.customerId === c.id || (t.related && c.company && t.related.includes(c.company)))
          && dateOf(t.dueAt) && dateOf(t.dueAt) < today);
        if (overdueTodos.length) { score += 40 + overdueTodos.length * 5; reasons.push(`${overdueTodos.length} 项待办已逾期`); }
        if (c.nextReminder?.includes("逾期") || (dateOf(c.nextReminder) && dateOf(c.nextReminder) < today)) {
          score += 30; reasons.push("跟进提醒已逾期");
        }
        const acts = store.customerActivities.filter((a) => a.customerId === c.id);
        const lastAct = acts.map((a) => dateOf(a.createdAt)).sort().at(-1) ?? "";
        if (!lastAct) { score += 15; reasons.push("还没有跟进记录"); }
        else {
          const days = Math.floor((Date.parse(today) - Date.parse(lastAct)) / 86400_000);
          if (days >= 14) { score += Math.min(25, days); reasons.push(`${days} 天没跟进`); }
        }
        const staleDeals = store.deals.filter((d) => d.teamId === teamId && d.customerId === c.id
          && d.stage !== "成交" && d.stage !== "丢单"
          && dateOf(d.nextActionAt) && dateOf(d.nextActionAt) < today);
        if (staleDeals.length) { score += 25; reasons.push(`商机下一步已逾期（${staleDeals[0]!.title}）`); }
        if (typeof c.health === "number" && c.health < 60) { score += 10; reasons.push(`健康度偏低 ${c.health}`); }
        return { c, score, urgentReason: reasons.join("、") };
      }).filter((x) => x.score >= 25).sort((a, b) => b.score - a.score);
      return scored.slice(0, 20).map((x) => ({ ...withOwner(x.c), urgentReason: x.urgentReason }));
    }
    // 简单过滤：按公司/联系人模糊匹配
    const name = filters["name"] as string | undefined;
    const company = filters["company"] as string | undefined;
    const keyword = (filters["keyword"] as string | undefined) ?? name ?? company;
    if (keyword) {
      list = list.filter((c) =>
        c.company?.includes(keyword) || c.contact?.includes(keyword)
      );
    }
    return list.slice(0, 20).map(withOwner);
  },
  getProducts: async (filters) => {
    const keyword = typeof filters["keyword"] === "string" ? filters["keyword"].trim() : "";
    let list = store.products.filter((p) => p.teamId === teamId);
    if (keyword) {
      const kw = keyword.toLowerCase();
      list = list.filter((p) => [p.nameZh, p.nameEn, p.model, p.category, p.descriptionZh, p.descriptionEn, ...(p.tags ?? [])]
        .some((v) => v?.toLowerCase().includes(kw)));
      // 整词没命中时按字拆再试（如「轮毂一对」），别直接报没有。
      if (!list.length && keyword.length > 2) {
        const parts = [...keyword].filter((ch) => /[\u4e00-\u9fff]/.test(ch));
        list = store.products.filter((p) => p.teamId === teamId
          && parts.some((ch) => `${p.nameZh}${p.category}`.includes(ch)));
      }
    }
    return { total: list.length, items: list.slice(0, 20) };
  },
  getLeads: async (filters) => {
    let list = scoped(store.leads);
    const name = filters["name"] as string | undefined;
    const company = filters["company"] as string | undefined;
    const keyword = name ?? company;
    if (keyword) {
      list = list.filter((l) =>
        l.company?.includes(keyword) || l.contact?.includes(keyword)
      );
    }
    return list.slice(0, 20);
  },
  getDeals: async (filters) => {
    let list = scoped(store.deals);
    const keyword = (filters["keyword"] ?? filters["title"] ?? filters["name"]) as string | undefined;
    const stage = filters["stage"] as string | undefined;
    if (keyword) list = list.filter((d) => d.title?.includes(keyword));
    if (stage) list = list.filter((d) => d.stage === stage);
    return list.slice(0, 20);
  },
  getTodos: async (filters) => {
    let list = scoped(store.todos).filter((t) => !t.done);
    const keyword = filters["keyword"] as string | undefined;
    if (keyword) list = list.filter((t) => t.title?.includes(keyword) || t.related?.includes(keyword));
    return list.slice(0, 20);
  },
  getOrders: async (filters) => {
    let list = scoped(store.orders);
    const keyword = (filters["keyword"] ?? filters["name"]) as string | undefined;
    const status = filters["status"] as string | undefined;
    if (keyword) list = list.filter((o) => o.orderNo?.includes(keyword) || o.customerName?.includes(keyword) || o.companyOrderNo?.includes(keyword));
    if (status) list = list.filter((o) => o.status === status);
    return list.slice(0, 20);
  },
  getFollowups: async () => {
    // 跟进记录：暂用客户的 nextReminder 汇总代替
    // 完整的跟进记录在 activities 表中，后续接入
    return store.customers
      .filter((c) => c.teamId === teamId && c.nextReminder)
      .slice(0, 20)
      .map((c) => ({ customerId: c.id, company: c.company, nextReminder: c.nextReminder }));
  },
  getStats: async () => ({
    totalCustomers: scoped(store.customers).length,
    totalLeads: scoped(store.leads).length,
    totalDeals: scoped(store.deals).length,
    totalDealAmount: store.deals
      .filter((d) => d.teamId === teamId)
      .reduce((sum, d) => sum + (d.amount ?? 0), 0),
    wonDeals: store.deals.filter((d) => d.teamId === teamId && d.stage === "成交").length,
    totalOrders: scoped(store.orders).length,
    openTodos: scoped(store.todos).filter((t) => !t.done).length,
  })
    };
    const findCustomer = (idOrName: string) => {
      const list = scoped(store.customers);
      return list.find((c) => c.id === idOrName)
        ?? list.find((c) => c.company === idOrName)
        ?? list.filter((c) => c.company?.includes(idOrName) || c.contact?.includes(idOrName))[0];
    };
    const agentCtx = {
      query: queryCtx,
      getCustomerDetail: async (idOrName: string) => {
        const customer = findCustomer(idOrName);
        if (!customer) return { found: false, note: "没找到这个客户（或不在你的可见范围）" };
        return {
          found: true,
          customer: withOwner(customer),
          deals: scoped(store.deals).filter((d) => d.customerId === customer.id),
          orders: scoped(store.orders).filter((o) => o.customerId === customer.id),
          activities: store.customerActivities.filter((a) => a.customerId === customer.id).slice(-20),
          todos: scoped(store.todos).filter((t) => t.customerId === customer.id && !t.done),
        };
      },
      getWhatsApp: async (idOrName: string) => {
        const customer = findCustomer(idOrName);
        if (!customer) return { found: false, note: "没找到这个客户（或不在你的可见范围）" };
        const local = store.whatsappMessages
          .filter((m) => m.customerId === customer.id)
          .slice(-50)
          .map((m) => ({ direction: m.direction, at: m.createdAt, content: (m.contentTranslated || m.content || "").slice(0, 800) }));
        let remote: unknown = null;
        try {
          remote = await getWhatsAppMessagesForSteward(user, customer.whatsapp || customer.phone || "");
        } catch { remote = { found: false, note: "WhatsApp 通讯服务暂不可用" }; }
        return { customer: { id: customer.id, company: customer.company, contact: customer.contact, stage: customer.stage }, localMessages: local, communication: remote };
      },
      getWhatsAppPending: async () => {
        try {
          return await getWhatsAppPendingForSteward(user);
        } catch (err) {
          return { found: false, note: `WhatsApp 通讯服务暂不可用：${err instanceof Error ? err.message : "未知错误"}` };
        }
      },
    };

    // 工具循环优先（上下文+连续查办+WhatsApp 分析）；问候/明确问法走本地快路不吃模型；
    // 模型不支持工具或上游故障时回退旧意图解析，不让管家全线变哑。
    if (!stewardSmallTalkReply(message) && !stewardLocalIntent(message, history)) {
      try {
        const outcome = await runStewardAgent({
          instruction: message, user, history, workingState: conv.workingState, ctx: agentCtx,
        });
        updateStewardWorkingState(conv.id, outcome.workingState);
        if (outcome.kind === "answer") {
          const exec = createStewardExecution(message,
            { intent: "chat", confidence: 1, params: {}, riskLevel: "safe", explanation: "" }, user);
          exec.status = "executed";
          exec.resultSummary = outcome.summary;
          exec.resultData = outcome.data;
          exec.executedAt = new Date().toISOString();
          addStewardMessage(conv.id, "assistant", outcome.summary, exec.id);
          res.json({ ok: true, execution: exec, conversationId: conv.id });
          return;
        }
        const exec = createStewardExecution(message, outcome.parsed, user);
        addStewardMessage(conv.id, "assistant", exec.resultSummary ?? "请确认操作", exec.id);
        res.json({ ok: true, execution: exec, conversationId: conv.id, needsConfirm: true });
        return;
      } catch (err) {
        // 留日志再回退旧路（旧版静默吞错，上游 502 时无从定位；不记密钥/正文）。
        console.error("[ai-steward] agent failed, fallback:", err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300));
      }
    }

    // 解析意图
    let intent;
    try {
      intent = await parseStewardIntent(message, user, history);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "AI 解析失败";
      addStewardMessage(conv.id, "assistant", errMsg);
      res.status(/未开通|未配置/.test(errMsg) ? 503 : /超时/.test(errMsg) ? 504 : 500).json({ ok: false, message: errMsg });
      return;
    }

    // 创建执行记录
    const exec = createStewardExecution(message, intent, user);

    // 安全操作（纯查询）直接执行
    if (intent.riskLevel === "safe") {

      try {
        const result = await executeStewardQuery(intent, queryCtx);

        exec.status = "executed";
        exec.resultSummary = result.summary;
        exec.resultData = result.data;
        exec.executedAt = new Date().toISOString();

        addStewardMessage(conv.id, "assistant", result.summary, exec.id);
        res.json({ ok: true, execution: exec, conversationId: conv.id });
        return;
      } catch (err) {
        exec.status = "failed";
        exec.error = err instanceof Error ? err.message : "执行失败";
        addStewardMessage(conv.id, "assistant", `执行失败：${exec.error}`, exec.id);
        res.status(500).json({ ok: false, message: exec.error, execution: exec });
        return;
      }
    }

    // 需要确认的操作
    addStewardMessage(conv.id, "assistant", exec.resultSummary ?? "请确认操作", exec.id);
    res.json({ ok: true, execution: exec, conversationId: conv.id, needsConfirm: true });
  }));

  // 确认/取消危险操作
  // P0-3 FIX (2026-12-06): Previously this only returned intent+params and
  // expected the frontend to call business APIs — no executor existed, so
  // confirmed operations never executed and the confirm token gated nothing
  // (a caller could bypass the frontend and hit business APIs directly).
  // Now the mutation executes server-side, inside this call, after the
  // token check, and the execution record is updated to executed/failed.
  app.post("/api/ai-steward/confirm", requireAuth, asyncRoute(async (req, res) => {
    const parsed = stewardConfirmSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, message: "参数无效", errors: parsed.error.issues });
      return;
    }

    const { confirmToken, confirmed } = parsed.data;
    const pending = getPendingConfirm(confirmToken);
    if (!pending) {
      res.status(404).json({ ok: false, message: "确认令牌已过期或不存在" });
      return;
    }

    // 校验归属
    if (pending.user.id !== req.user!.id || pending.user.teamId !== req.user!.teamId) {
      res.status(403).json({ ok: false, message: "无权确认此操作" });
      return;
    }

    consumePendingConfirm(confirmToken);
    const user = req.user!;
    const store = getStore();

    if (!confirmed) {
      updateStewardExecution(pending.executionId, user.teamId, {
        status: "cancelled",
        resultSummary: "操作已取消",
        executedAt: new Date().toISOString(),
      });
      res.json({ ok: true, message: "操作已取消", cancelled: true });
      return;
    }

    // 写操作上下文：所有操作按 teamId 隔离，跨租户一律拒绝。
    const ctx: StewardMutationContext = {
      createCustomer: async (input) => {
        const country = input.country || "未知";
        // 与 POST /api/customers 同一去重口径（公司+国家），findDuplicateCustomer
        // 是 customers 路由的局部函数，此处用同一 entityDuplicateKey 实现。
        const dupKey = entityDuplicateKey(input.company, country);
        const duplicate = store.customers.find((item) =>
          item.teamId === user.teamId
          && entityDuplicateKey(item.company, item.country) === dupKey
        );
        if (duplicate) {
          throw new Error(`客户已存在：「${duplicate.company}」（${duplicate.country || "国家未知"}），不能重复添加`);
        }
        // 默认值与手动创建客户（POST /api/customers）同一口径。
        const now = new Date().toISOString();
        const companyFullName = input.company;
        const customer: Customer = {
          id: `c_${Date.now()}_${randomIdSuffix()}`,
          company: input.company,
          country,
          contact: input.contact || "待维护",
          whatsapp: input.whatsapp || "",
          ownerId: user.id,
          teamId: user.teamId,
          stage: "询盘",
          amount: 0,
          health: 72,
          source: input.source || "AI 管家",
          grade: "C",
          lifecycleStatus: "open",
          nextReminder: "明天 10:00",
          wecomBound: false,
          billingName: companyFullName,
          companyFullName,
          billingAddress: "",
          documentContact: input.contact || "待维护",
          contactRemark: input.contactRemark || "",
          phone: input.phone || "",
          email: input.email || "",
          website: input.website || "",
          defaultPortDischarge: "",
          defaultIncoterm: "",
          defaultPaymentTerm: "",
        };
        store.customers.unshift(customer);
        await store.persist();
        return { summary: `已创建客户「${customer.company}」`, data: customer };
      },
      updateCustomer: async (customerId, fields) => {
        const customer = store.customers.find((c) => c.id === customerId && c.teamId === user.teamId);
        if (!customer) throw new Error("客户不存在或不属于本团队");
        Object.assign(customer, fields);
        await store.persist();
        return { summary: `已更新客户「${customer.company}」`, data: customer };
      },
      deleteCustomer: async (customerId) => {
        const idx = store.customers.findIndex((c) => c.id === customerId && c.teamId === user.teamId);
        if (idx < 0) throw new Error("客户不存在或不属于本团队");
        const customer = store.customers[idx]!;
        // 有未丢单商机关联时拒绝删除，防止误删业务数据。
        const blockingDeal = store.deals.find((d) => d.customerId === customerId && d.stage !== "丢单");
        if (blockingDeal) {
          throw new Error(`客户「${customer.company}」仍有关联商机「${blockingDeal.title}」，请先处理商机再删除`);
        }
        store.customers.splice(idx, 1);
        await store.persist();
        return { summary: `已删除客户「${customer.company}」`, data: { id: customerId } };
      },
      createFollowup: async (input) => {
        const customer = store.customers.find((c) => c.id === input.customerId && c.teamId === user.teamId);
        if (!customer) throw new Error("客户不存在或不属于本团队");
        customer.nextReminder = input.nextReminder || input.content?.slice(0, 100) || "待跟进";
        await store.persist();
        return { summary: `已为客户「${customer.company}」创建跟进提醒：${customer.nextReminder}`, data: customer };
      },
      createTodo: async (input) => {
        const todo = {
          id: `t_${Date.now()}_${randomIdSuffix()}`,
          title: input.title,
          type: "other" as const,
          priority: "normal" as const,
          status: "pending" as const,
          pinState: "" as const,
          dueAt: input.dueAt || "",
          ownerId: user.id,
          teamId: user.teamId,
          related: input.related || "",
          remark: input.remark || "",
          done: false,
          createdAt: new Date().toISOString(),
          historyAt: "",
        };
        store.todos.unshift(todo);
        await store.persist();
        return { summary: `已新建待办「${todo.title}」${todo.dueAt ? `，到期 ${todo.dueAt}` : ""}${todo.remark ? `，备注 ${todo.remark}` : ""}`, data: todo };
      },
      updateDealStage: async (input) => {
        const stages = ["询盘", "已联系", "已报价", "样品", "谈判", "成交", "丢单"] as const;
        if (!(stages as readonly string[]).includes(input.stage)) throw new Error(`阶段「${input.stage}」不对，只能是：${stages.join("/")}`);
        let deal = input.dealId ? store.deals.find((d) => d.id === input.dealId && d.teamId === user.teamId) : undefined;
        if (!deal && input.title) {
          const hits = store.deals.filter((d) => d.teamId === user.teamId && d.title?.includes(input.title!));
          if (hits.length > 1) throw new Error(`找到 ${hits.length} 个名字相近的商机，请说清是哪一个：${hits.slice(0, 5).map((d) => d.title).join("、")}`);
          deal = hits[0];
        }
        if (!deal) throw new Error("商机不存在或不属于本团队");
        if (deal.archivedAt) throw new Error("已归档商机不能推进阶段");
        if (deal.stage === "成交" || deal.stage === "丢单") throw new Error("已关闭商机不能直接推进，请先在商机页重新打开");
        if (deal.stage === input.stage) throw new Error(`商机已经在「${input.stage}」阶段了`);
        const fromStage = deal.stage;
        const now = new Date().toISOString();
        deal.stage = input.stage as typeof deal.stage;
        deal.stageChangedAt = now;
        if (input.stage === "丢单") {
          deal.closedAt = now;
          deal.lostReasonCategory = "AI 管家";
          deal.lostReason = input.reason || "";
          deal.nextAction = "完成丢单复盘";
        } else if (input.stage === "成交") {
          deal.closedAt = now;
          deal.wonReason = input.wonReason || "";
        }
        createDealEvent({
          dealId: deal.id,
          type: input.stage === "丢单" ? "lost" : input.stage === "成交" ? "won" : "stage",
          content: input.stage === "丢单" ? `AI 管家丢单：${input.reason}` : `AI 管家推进阶段：${fromStage} → ${input.stage}`,
          operatorId: user.id,
          fromStage,
          toStage: deal.stage,
          nextAction: deal.nextAction,
          nextActionAt: deal.nextActionAt,
          createdAt: now,
        });
        await store.persist();
        return { summary: `商机「${deal.title}」已从「${fromStage}」推进到「${input.stage}」`, data: deal };
      },
      sendEmail: async (input) => {
        // 收件人必须是本团队客户/线索的邮箱，防止 AI 被诱导向任意邮箱发信。
        const toLower = input.to.trim().toLowerCase();
        const known = store.customers.some((c) => c.teamId === user.teamId && c.email?.toLowerCase() === toLower)
          || store.leads.some((l) => l.teamId === user.teamId && l.email?.toLowerCase() === toLower);
        if (!known) throw new Error("收件人不是本团队客户/线索的邮箱，拒绝发送");
        // sendOutboundEmail 需要 store 用户（含发件邮箱配置），与 mail 路由同一口径。
        const storeUser = store.users.find((item) => item.id === user.id);
        if (!storeUser) throw new Error("账号不存在");
        await sendOutboundEmail(storeUser, { to: input.to, subject: input.subject, body: input.body });
        return { summary: `邮件已发送至 ${input.to}`, data: { to: input.to, subject: input.subject } };
      },
    };

    try {
      const result = await executeStewardMutation(pending, user, ctx);
      const exec = updateStewardExecution(pending.executionId, user.teamId, {
        status: "executed",
        resultSummary: result.summary,
        resultData: result.data,
        executedAt: new Date().toISOString(),
      });
      const conv = getOrCreateConversation(user);
      addStewardMessage(conv.id, "assistant", result.summary, exec?.id);
      res.json({ ok: true, message: result.summary, execution: exec, resultData: result.data });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "执行失败";
      const exec = updateStewardExecution(pending.executionId, user.teamId, {
        status: "failed",
        error: errMsg,
        executedAt: new Date().toISOString(),
      });
      res.status(500).json({ ok: false, message: errMsg, execution: exec });
    }
  }));

  // 执行历史
  app.get("/api/ai-steward/executions", requireAuth, asyncRoute(async (req, res) => {
    const limit = Math.min(100, Math.max(1, Number(req.query["limit"] ?? 50)));
    const list = listStewardExecutions(req.user!.teamId, limit, req.user!.role === "sales" ? req.user!.id : undefined);
    res.json({ ok: true, executions: list });
  }));

  // 执行详情
  app.get("/api/ai-steward/executions/:id", requireAuth, asyncRoute(async (req, res) => {
    const exec = getStewardExecution(req.params["id"]!, req.user!.teamId);
    if (!exec) {
      res.status(404).json({ ok: false, message: "执行记录不存在" });
      return;
    }
    res.json({ ok: true, execution: exec });
  }));

  // 获取当前对话（按用户隔离；切页面/刷新回来恢复历史）
  app.get("/api/ai-steward/conversation", requireAuth, asyncRoute(async (req, res) => {
    const conv = getOrCreateConversation(req.user!);
    res.json({ ok: true, conversation: conv });
  }));

  // 新建/清空对话：前端先弹确认框，用户点了才调这里；只清本人消息与工作状态。
  app.delete("/api/ai-steward/conversation", requireAuth, asyncRoute(async (req, res) => {
    const conv = clearStewardConversation(req.user!);
    res.json({ ok: true, conversation: conv, message: "对话已清空，可以开始新对话" });
  }));
}
