/**
 * 线索智能评分：只做展示，不改后端、不改 intent 的高中低分级。
 * 满分 100，5 个维度各 20 分：
 *  ① 公司规模（estimated_amount）：金额越大分越高，没有金额给基础分 8 分；
 *  ② 国别活跃度（country）：欧美主要市场 20 分，其他 12 分，未知 8 分；
 *  ③ 行为互动（lastActivityAt 距今）：越近分越高；
 *  ④ 来源权重（source / sourceChannel）：高质量来源 20 分，一般 12 分，其他 8 分；
 *  ⑤ 采购意向（intent）：高 20、中 12、低 5，未知 8。
 */
import type { Lead } from "../app/api";

export interface LeadScoreDetail {
  label: string;
  score: number;
  max: number;
  reason: string;
}

export interface LeadScore {
  total: number;
  details: LeadScoreDetail[];
}

/** 欧美主要市场：外贸获客的主力区域，分高一点。 */
const TOP_MARKETS = new Set([
  "美国", "USA", "United States", "美国（USA）",
  "德国", "Germany", "英国", "United Kingdom", "UK",
  "法国", "France", "加拿大", "Canada",
  "澳大利亚", "Australia", "荷兰", "Netherlands",
  "意大利", "Italy", "西班牙", "Spain",
  "阿联酋", "UAE", "United Arab Emirates",
  "沙特", "Saudi Arabia", "日本", "Japan", "韩国", "Korea",
]);

/** 高质量来源：主动抓取和表单留资的线索，意向相对明确。 */
const HIGH_QUALITY_SOURCES = ["scrapling", "表单线索", "网站表单", "website", "官网", "展会", "转介绍", "推荐"];

function scoreAmount(estimatedAmount?: number): LeadScoreDetail {
  const amount = Number(estimatedAmount || 0);
  if (amount >= 100000) return { label: "公司规模", score: 20, max: 20, reason: `预估金额 ¥${amount.toLocaleString()}，规模大` };
  if (amount >= 50000) return { label: "公司规模", score: 16, max: 20, reason: `预估金额 ¥${amount.toLocaleString()}` };
  if (amount >= 10000) return { label: "公司规模", score: 12, max: 20, reason: `预估金额 ¥${amount.toLocaleString()}` };
  if (amount > 0) return { label: "公司规模", score: 10, max: 20, reason: `预估金额 ¥${amount.toLocaleString()}，偏小` };
  return { label: "公司规模", score: 8, max: 20, reason: "没有预估金额，给基础分" };
}

function scoreCountry(country?: string): LeadScoreDetail {
  const c = (country || "").trim();
  if (!c || c === "未知") return { label: "国别活跃度", score: 8, max: 20, reason: "国家未知" };
  if (TOP_MARKETS.has(c)) return { label: "国别活跃度", score: 20, max: 20, reason: `${c}是主要市场` };
  return { label: "国别活跃度", score: 12, max: 20, reason: `${c}是一般市场` };
}

function scoreActivity(lastActivityAt?: string): LeadScoreDetail {
  const raw = (lastActivityAt || "").trim();
  if (!raw) return { label: "行为互动", score: 8, max: 20, reason: "没有活动记录" };
  // 后端有时写“刚刚”这种相对时间，直接算最高分。
  if (raw === "刚刚" || raw.includes("刚刚") || raw.includes("分钟前")) {
    return { label: "行为互动", score: 20, max: 20, reason: "刚刚有活动" };
  }
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return { label: "行为互动", score: 8, max: 20, reason: "活动时间无法解析" };
  const days = (Date.now() - d.getTime()) / 86400000;
  if (days <= 3) return { label: "行为互动", score: 20, max: 20, reason: "3 天内有活动" };
  if (days <= 7) return { label: "行为互动", score: 16, max: 20, reason: "7 天内有活动" };
  if (days <= 30) return { label: "行为互动", score: 12, max: 20, reason: "30 天内有活动" };
  return { label: "行为互动", score: 6, max: 20, reason: "超过 30 天没活动" };
}

function scoreSource(source?: string, sourceChannel?: string): LeadScoreDetail {
  const text = `${source || ""} ${sourceChannel || ""}`.toLowerCase();
  if (HIGH_QUALITY_SOURCES.some((s) => text.includes(s.toLowerCase()))) {
    return { label: "来源权重", score: 20, max: 20, reason: `来源是 ${source || sourceChannel || "高质量渠道"}` };
  }
  if (!text.trim()) return { label: "来源权重", score: 8, max: 20, reason: "来源未知" };
  return { label: "来源权重", score: 12, max: 20, reason: `来源是 ${source || sourceChannel || "一般渠道"}` };
}

function scoreIntent(intent?: string): LeadScoreDetail {
  const v = (intent || "").trim();
  if (v === "高") return { label: "采购意向", score: 20, max: 20, reason: "高意向" };
  if (v === "中") return { label: "采购意向", score: 12, max: 20, reason: "中意向" };
  if (v === "低") return { label: "采购意向", score: 5, max: 20, reason: "低意向" };
  return { label: "采购意向", score: 8, max: 20, reason: "意向未分级" };
}

/** 给一条线索算智能评分（0-100），并返回 5 项各自的得分和原因。 */
export function calcLeadScore(lead: Lead): LeadScore {
  const details = [
    scoreAmount(lead.estimatedAmount),
    scoreCountry(lead.country),
    scoreActivity(lead.lastActivityAt),
    scoreSource(lead.source, lead.sourceChannel),
    scoreIntent(lead.intent),
  ];
  const total = details.reduce((sum, d) => sum + d.score, 0);
  return { total: Math.min(100, Math.max(0, total)), details };
}
