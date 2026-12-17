import type { Contact } from "../../shared/types.js";
import type { Repository } from "../db/repository.js";
import type { RealtimeHub } from "../realtime.js";
import { CrmClient, ensureCrmCustomerForWhatsAppContact, normalizePhone } from "./crm-client.js";

/**
 * 入站自动建档：与手动「关联进 CRM 客户」走同一条真路。
 *
 * 此前 Baileys / Meta 入站只调 repository.createCrmContact 写插件自己的
 * crm_contacts 沙盒表，界面显示已开启自动建档，CRM 客户列表和公池里
 * 却找不到人——和手动关联修掉的是同一类假成功，只是换了入口。
 *
 * 失败口径：消息已经落库，建档失败不许拖垮入站处理；不写 anywhere_crm
 * 关联标记、不假装成功，留审计日志，下一条入站消息会自然重试。
 * Demo 通道不走这里（演示数据不该进真 CRM），仍保留沙盒行为。
 */
export type CrmAutoCreateHandler = (accountId: string, contact: Contact) => Promise<void>;

export class CrmAutoCreateService {
  /** 同一号码并发入站只建一次，其余等同一个结果。 */
  private readonly inFlight = new Map<string, Promise<void>>();

  constructor(
    private readonly repository: Repository,
    private readonly crmClient: CrmClient,
    private readonly realtime: RealtimeHub
  ) {}

  readonly handleInbound: CrmAutoCreateHandler = async (accountId, contact) => {
    const account = await this.repository.getAccount(accountId);
    const ownerUserId = account?.ownerUserId ?? "";
    if (!ownerUserId) return;
    const preference = await this.repository.getTranslationPreference(ownerUserId);
    if (!preference.crmAutoCreate) return;

    const phone = normalizePhone(contact.phone);
    if (!phone) return;
    const key = `${ownerUserId}:${phone}`;
    const pending = this.inFlight.get(key);
    if (pending) return pending;
    const task = this.createIfNeeded(accountId, contact, ownerUserId, phone).finally(() => {
      if (this.inFlight.get(key) === task) this.inFlight.delete(key);
    });
    this.inFlight.set(key, task);
    return task;
  };

  /**
   * 已有 anywhere_crm 关联也要验真：历史上同名不同号曾误认领到旧客户，
   * sourceContactId 指向的客户 WhatsApp 与本号码对不上就重新建档自愈。
   * CRM 查不到时保守跳过（不重复建），下一条入站再验。
   */
  private async existingLinkIsValid(ownerUserId: string, customerId: string, phone: string): Promise<boolean> {
    try {
      const payload = await this.crmClient.getJson<{ customers?: Array<{ id: string; whatsapp?: string }> }>(
        ownerUserId, "/api/customers", { query: { scope: "mine" } }
      );
      const customer = (payload.customers ?? []).find((item) => item.id === customerId);
      if (!customer) return false;
      const customerPhone = normalizePhone(customer.whatsapp);
      return !customerPhone || customerPhone === phone;
    } catch {
      return true;
    }
  }

  private async createIfNeeded(
    accountId: string,
    contact: Contact,
    ownerUserId: string,
    phone: string
  ): Promise<void> {
    // 只有 source=anywhere_crm 才算真关联；旧沙盒行（source=baileys/meta/demo）
    // 是假成功残留，不能挡住真建档，upsertExternalCrmContact 会把它升级。
    const existing = (await this.repository.listCrmContacts()).find(
      (item) => normalizePhone(item.phone) === phone && item.source === "anywhere_crm"
    );
    if (existing && await this.existingLinkIsValid(ownerUserId, existing.sourceContactId, phone)) return;
    try {
      const ensured = await ensureCrmCustomerForWhatsAppContact(this.crmClient, ownerUserId, contact);
      const crmContact = await this.repository.upsertExternalCrmContact(contact.id, {
        id: ensured.customer.id,
        name: ensured.customer.company,
        phone: contact.phone
      });
      this.realtime.publish("crm.contact.created", accountId, crmContact);
      await this.repository.audit("crm.auto_create", "contact", contact.id, "success", {
        customerId: ensured.customer.id,
        created: ensured.created
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : "unknown error";
      await this.repository
        .audit("crm.auto_create", "contact", contact.id, "failed", { error: detail.slice(0, 500) })
        .catch(() => undefined);
      this.realtime.publish("provider.event.failed", accountId, {
        provider: contact.source,
        event: "crm.auto_create",
        error: `自动建档失败，客户还没进 CRM，下一条消息会重试：${detail}`
      });
    }
  }
}
