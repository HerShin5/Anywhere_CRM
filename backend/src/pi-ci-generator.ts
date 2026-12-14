/**
 * 一键生成 PI/CI 单据（第三批功能，2026-12-06）
 *
 * 从商机（Deal）或订单（Order）一键生成形式发票（PI）或商业发票（CI）：
 * - 买方信息取自客户档案（billingName / billingAddress / documentContact）
 * - 明细取自商机 items 或订单 OrderItem，自动关联产品档案补 HS 编码/原产国
 * - 币种、贸易条款、付款方式、起运港/目的港取自商机/订单，缺失时走单据默认配置
 * - 单据号按 `PI-YYYYMMDD-NNN` / `CI-YYYYMMDD-NNN` 自动编号，同一团队同一天内顺序递增
 *
 * 安全：调用方必须先校验商机/订单/客户归属（canSeeOwner），本模块不绕过权限。
 */
import { randomUUID } from "node:crypto";
import type { Customer, Deal, DealItem, Order, OrderItem, Product, TradeDocument, TradeDocumentItem } from "./types.js";
import type { CrmStore } from "./store.js";
import { shanghaiToday } from "./local-date.js";

export type PiCiDocumentType = "PI" | "CI";

export interface PiCiGenerateOptions {
  type: PiCiDocumentType;
  /** 覆盖语言，默认 EN */
  language?: TradeDocument["language"];
  /** 覆盖模板风格，默认走单据默认配置 */
  templateStyle?: TradeDocument["templateStyle"];
  /** 覆盖单据标题，默认自动生成 */
  title?: string;
  /** 覆盖备注 */
  notes?: string;
}

/** 单据号前缀：PI / CI */
function documentNumberPrefix(type: PiCiDocumentType): string {
  return type;
}

/**
 * 生成下一个单据号：`PI-20261206-001`。
 * 同一团队、同一类型、同一天内按已有最大序号 +1；跨天从 001 重新开始。
 */
export function nextDocumentNumber(store: CrmStore, type: PiCiDocumentType, teamId: string, issueDate = shanghaiToday()): string {
  const day = issueDate.replace(/-/gu, "");
  const prefix = `${documentNumberPrefix(type)}-${day}-`;
  let maxSeq = 0;
  for (const document of store.tradeDocuments) {
    if (document.teamId !== teamId || document.type !== type) continue;
    if (!document.number.startsWith(prefix)) continue;
    const seq = Number(document.number.slice(prefix.length));
    if (Number.isInteger(seq) && seq > maxSeq) maxSeq = seq;
  }
  return `${prefix}${String(maxSeq + 1).padStart(3, "0")}`;
}

function findProductForItem(store: CrmStore, teamId: string, productName: string, model: string): Product | undefined {
  const normalize = (value: string) => value.trim().toLocaleLowerCase().replace(/[\s_-]+/gu, " ");
  const name = normalize(productName);
  const modelNorm = normalize(model);
  if (!name && !modelNorm) return undefined;
  return store.products.find((candidate) => {
    if (candidate.teamId !== teamId) return false;
    const candidates = [candidate.nameEn, candidate.nameZh, candidate.model].map((value) => normalize(value || ""));
    return (name && candidates.includes(name)) || (modelNorm && candidates.includes(modelNorm));
  });
}

function dealItemToDocumentItem(item: DealItem, store: CrmStore, teamId: string, index: number): TradeDocumentItem {
  const product = findProductForItem(store, teamId, item.product, item.model || "");
  return {
    id: `tdi_${Date.now()}_${index}_${randomUUID().slice(0, 8)}`,
    productId: item.productId || product?.id || "",
    product: item.product,
    model: item.model || product?.model || "",
    hsCode: product?.hsCode || "",
    quantity: Number(item.quantity || 0),
    unit: "PCS",
    unitPrice: Number(item.unitPrice || 0),
    // 产品档案无原产国字段，默认 CN，可在单据编辑页修改
    originCountry: "CN",
    weightKg: 0,
    packageCount: 0
  };
}

function orderItemToDocumentItem(item: OrderItem, store: CrmStore, teamId: string, index: number): TradeDocumentItem {
  const product = findProductForItem(store, teamId, item.product, item.spec || "");
  return {
    id: `tdi_${Date.now()}_${index}_${randomUUID().slice(0, 8)}`,
    productId: product?.id || "",
    product: item.product,
    model: item.spec || product?.model || "",
    hsCode: product?.hsCode || "",
    quantity: Number(item.qty || 0),
    unit: item.unit || "PCS",
    unitPrice: Number(item.unitPrice || 0),
    // 产品档案无原产国字段，默认 CN，可在单据编辑页修改
    originCountry: "CN",
    weightKg: 0,
    packageCount: 0
  };
}

/** 从商机取明细：优先 items 数组，缺失时用商机扁平字段拼一行。 */
export function buildItemsFromDeal(deal: Deal, store: CrmStore): TradeDocumentItem[] {
  if (deal.items?.length) {
    return deal.items.map((item, index) => dealItemToDocumentItem(item, store, deal.teamId, index));
  }
  if (deal.product?.trim()) {
    return [dealItemToDocumentItem(
      { id: `deal-${deal.id}`, product: deal.product, model: "", quantity: deal.quantity || 1, unitPrice: deal.unitPrice || 0 },
      store,
      deal.teamId,
      0
    )];
  }
  return [];
}

/** 从订单取明细：优先 OrderItem 行，缺失时用商机明细兜底。 */
export function buildItemsFromOrder(order: Order, deal: Deal | undefined, store: CrmStore): TradeDocumentItem[] {
  const orderItems = store.orderItems.filter((item) => item.orderId === order.id);
  if (orderItems.length) {
    return orderItems
      .sort((a, b) => a.lineNo - b.lineNo)
      .map((item, index) => orderItemToDocumentItem(item, store, order.teamId, index));
  }
  if (deal) return buildItemsFromDeal(deal, store);
  return [];
}

export interface PiCiDocumentBodyInput {
  type: PiCiDocumentType;
  title: string;
  number: string;
  issueDate: string;
  customerId: string;
  dealId: string;
  orderId: string;
  buyer: string;
  buyerAddress: string;
  buyerContact: string;
  currency: string;
  incoterm: string;
  paymentTerm: string;
  portLoading: string;
  portDischarge: string;
  notes: string;
  language: TradeDocument["language"];
  templateStyle?: TradeDocument["templateStyle"];
  items: TradeDocumentItem[];
}

function buyerInfoFromCustomer(customer: Customer): { buyer: string; buyerAddress: string; buyerContact: string } {
  return {
    buyer: customer.billingName || customer.companyFullName || customer.company,
    buyerAddress: customer.billingAddress || "",
    buyerContact: customer.documentContact || customer.contact || ""
  };
}

function defaultTitle(type: PiCiDocumentType, customer: Customer, number: string): string {
  const label = type === "PI" ? "Proforma Invoice" : "Commercial Invoice";
  return `${label} ${number} - ${customer.billingName || customer.companyFullName || customer.company}`;
}

/**
 * 从商机构建 PI/CI 单据 body（不含卖方/银行等默认项，那些由
 * applyDocumentCreationDefaults 在路由层补齐）。
 */
export function buildBodyFromDeal(
  deal: Deal,
  customer: Customer,
  store: CrmStore,
  options: PiCiGenerateOptions,
  issueDate = shanghaiToday()
): PiCiDocumentBodyInput {
  const items = buildItemsFromDeal(deal, store);
  const number = nextDocumentNumber(store, options.type, deal.teamId, issueDate);
  const buyer = buyerInfoFromCustomer(customer);
  return {
    type: options.type,
    title: options.title || defaultTitle(options.type, customer, number),
    number,
    issueDate,
    customerId: customer.id,
    dealId: deal.id,
    orderId: deal.orderId || "",
    buyer: buyer.buyer,
    buyerAddress: buyer.buyerAddress,
    buyerContact: buyer.buyerContact,
    currency: deal.currency || "USD",
    incoterm: customer.defaultIncoterm || "",
    paymentTerm: customer.defaultPaymentTerm || "",
    portLoading: "",
    portDischarge: customer.defaultPortDischarge || "",
    notes: options.notes || "",
    language: options.language || "EN",
    templateStyle: options.templateStyle,
    items
  };
}

/**
 * 从订单构建 PI/CI 单据 body。订单优先，其次商机兜底。
 * CI 通常由已成交订单生成，PI 通常由商机生成，但两者都支持两种来源。
 */
export function buildBodyFromOrder(
  order: Order,
  deal: Deal | undefined,
  customer: Customer,
  store: CrmStore,
  options: PiCiGenerateOptions,
  issueDate = shanghaiToday()
): PiCiDocumentBodyInput {
  const items = buildItemsFromOrder(order, deal, store);
  const number = nextDocumentNumber(store, options.type, order.teamId, issueDate);
  const buyer = buyerInfoFromCustomer(customer);
  return {
    type: options.type,
    title: options.title || defaultTitle(options.type, customer, number),
    number,
    issueDate,
    customerId: customer.id,
    dealId: order.dealId || deal?.id || "",
    orderId: order.id,
    buyer: buyer.buyer,
    buyerAddress: buyer.buyerAddress,
    buyerContact: buyer.buyerContact,
    currency: order.currency || deal?.currency || "USD",
    incoterm: order.incoterm || customer.defaultIncoterm || "",
    paymentTerm: order.paymentTerm || customer.defaultPaymentTerm || "",
    portLoading: order.portLoading || "",
    portDischarge: order.portDischarge || customer.defaultPortDischarge || "",
    notes: options.notes || "",
    language: options.language || "EN",
    templateStyle: options.templateStyle,
    items
  };
}
