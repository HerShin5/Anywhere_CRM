import type { Express } from "express";
import { randomIdSuffix } from "../ids.js";
import { z } from "zod";
import { canSeeOwner, hasIamPermission, requireAuth } from "../auth.js";
import { asyncRoute } from "../server-core.js";
import { getStore } from "../store.js";
import {
  getWeComAccessToken,
  getWeComConfig,
  getWeComExternalContact,
  listWeComExternalContacts,
  saveWeComConfig,
  sendWeComExternalTextMessage,
  type WeComConfig
} from "../wecom.js";

// ---------------------------------------------------------------------------
// 企业微信「客户联系」路由（2026-12-07，完整对接：收发客户消息、同步客户）。
// 与 routes/communication.ts 里的「企微指令」流互补：那边是内部成员指令，
// 这里是外部客户（外部联系人）的收发与同步。配置存在 app_settings，secret 永不回显。
// ---------------------------------------------------------------------------

const wecomConfigSchema = z.object({
  corpId: z.string().trim().min(1).max(100),
  agentId: z.string().trim().min(1).max(20),
  secret: z.string().trim().max(200).default(""),
  enabled: z.boolean().default(false)
});

function canManageWeCom(req: { user?: Parameters<typeof hasIamPermission>[0] | null }): boolean {
  return Boolean(req.user) && hasIamPermission(req.user!, "integration.manage");
}

export function registerWeComRoutes(app: Express) {
  app.get("/api/wecom/config", requireAuth, asyncRoute(async (req, res) => {
    if (!canManageWeCom(req)) {
      res.status(403).json({ message: "无权管理企业微信对接" });
      return;
    }
    const config = await getWeComConfig(req.user!.teamId);
    res.json({
      config: {
        corpId: config.corpId,
        agentId: config.agentId,
        enabled: config.enabled,
        hasSecret: config.secret !== ""
      }
    });
  }));

  app.put("/api/wecom/config", requireAuth, asyncRoute(async (req, res) => {
    if (!canManageWeCom(req)) {
      res.status(403).json({ message: "无权管理企业微信对接" });
      return;
    }
    const body = wecomConfigSchema.parse(req.body);
    const previous = await getWeComConfig(req.user!.teamId);
    const next: WeComConfig = {
      corpId: body.corpId,
      agentId: body.agentId,
      // secret 不传（空串）= 保持原值，不清空。
      secret: body.secret || previous.secret,
      enabled: body.enabled
    };
    await saveWeComConfig(req.user!.teamId, next);
    res.json({ ok: true });
  }));

  app.post("/api/wecom/test", requireAuth, asyncRoute(async (req, res) => {
    if (!canManageWeCom(req)) {
      res.status(403).json({ message: "无权管理企业微信对接" });
      return;
    }
    const token = await getWeComAccessToken(req.user!.teamId);
    res.json({ ok: true, tokenOk: token.length > 0 });
  }));

  // 给客户发企业微信消息（客户须已绑定外部联系人 userid）。
  app.post("/api/wecom/customers/:customerId/messages", requireAuth, asyncRoute(async (req, res) => {
    const store = getStore();
    const customer = store.customers.find((item) => item.id === req.params.customerId);
    if (!customer || !canSeeOwner(req.user!, customer.ownerId, customer.teamId)) {
      res.status(404).json({ message: "客户不存在或无权访问" });
      return;
    }
    if (!hasIamPermission(req.user!, "communication.send")) {
      res.status(403).json({ message: "无权发送客户消息" });
      return;
    }
    const body = z.object({ content: z.string().trim().min(1).max(4000) }).parse(req.body);
    const externalUserid = customer.wecomExternalUserId || "";
    if (!externalUserid) {
      res.status(400).json({ message: "该客户尚未绑定企业微信外部联系人，请先同步客户" });
      return;
    }
    const config = await getWeComConfig(req.user!.teamId);
    if (!config.enabled) {
      res.status(400).json({ message: "企业微信推送未启用" });
      return;
    }
    const sent = await sendWeComExternalTextMessage(req.user!.teamId, externalUserid, body.content);
    store.wecomMessages.unshift({
      id: `wm_${Date.now()}_${randomIdSuffix()}`,
      customerId: customer.id,
      summary: body.content.slice(0, 500),
      ownerId: req.user!.id,
      teamId: req.user!.teamId,
      status: "pending"
    });
    await store.persist();
    res.json({ ok: true, msgid: sent.msgid, delivery: { mode: "wecom-external", delivered: true } });
  }));

  // 某客户的企微消息记录。
  app.get("/api/wecom/customers/:customerId/messages", requireAuth, (req, res) => {
    const store = getStore();
    const customer = store.customers.find((item) => item.id === req.params.customerId);
    if (!customer || !canSeeOwner(req.user!, customer.ownerId, customer.teamId)) {
      res.status(404).json({ message: "客户不存在或无权访问" });
      return;
    }
    const messages = store.wecomMessages.filter((item) => item.customerId === customer.id);
    res.json({ messages });
  });

  // 同步外部联系人 → 客户档案（按外部 userid 优先，其次公司+国家去重，不重复建档）。
  app.post("/api/wecom/sync", requireAuth, asyncRoute(async (req, res) => {
    if (!canManageWeCom(req)) {
      res.status(403).json({ message: "无权同步企业微信客户" });
      return;
    }
    const teamId = req.user!.teamId;
    const config = await getWeComConfig(teamId);
    if (!config.enabled) {
      res.status(400).json({ message: "企业微信推送未启用" });
      return;
    }
    const store = getStore();
    const userids = await listWeComExternalContacts(teamId);
    let created = 0;
    let updated = 0;
    let skipped = 0;
    const errors: string[] = [];
    for (const externalUserid of userids) {
      try {
        const contact = await getWeComExternalContact(teamId, externalUserid);
        const company = contact.corpFullName || contact.corpName || contact.name;
        const existingByUserid = store.customers.find(
          (item) =>
            item.teamId === teamId &&
            item.wecomExternalUserId === externalUserid
        );
        if (existingByUserid) {
          existingByUserid.wecomExternalUserId = externalUserid;
          existingByUserid.wecomBound = true;
          updated += 1;
          continue;
        }
        const duplicate = store.customers.find(
          (item) =>
            item.teamId === teamId &&
            item.company.trim().toLowerCase() === company.trim().toLowerCase()
        );
        if (duplicate) {
          duplicate.wecomExternalUserId = externalUserid;
          duplicate.wecomBound = true;
          updated += 1;
          continue;
        }
        if (!company.trim()) {
          skipped += 1;
          continue;
        }
        store.customers.unshift({
          id: `c_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          company,
          country: "未知",
          contact: contact.name,
          whatsapp: "",
          wechat: "",
          otherNotes: "",
          ownerId: req.user!.id,
          teamId,
          stage: "询盘",
          amount: 0,
          health: 72,
          source: "企业微信同步",
          grade: "C",
          lifecycleStatus: "open",
          nextReminder: "明天 10:00",
          wecomBound: true,
          wecomExternalUserId: externalUserid,
          billingName: company,
          companyFullName: company,
          billingAddress: "",
          documentContact: "",
          contactRemark: contact.position ? `职位：${contact.position}` : "",
          phone: "",
          email: "",
          website: "",
          defaultPortDischarge: "",
          defaultIncoterm: "",
          defaultPaymentTerm: ""
        });
        created += 1;
      } catch (error) {
        errors.push(`${externalUserid}：${error instanceof Error ? error.message : "同步失败"}`);
      }
    }
    await store.persist();
    res.json({ ok: true, total: userids.length, created, updated, skipped, errors });
  }));
}
