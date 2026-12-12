/** 全站币种显示口径：符号跟币种走，USD 是 $ 不是 ¥；未知币种显示代码。 */
export const CURRENCY_SYMBOL: Record<string, string> = {
  USD: "$",
  CNY: "¥",
  RMB: "¥",
  EUR: "€",
  GBP: "£",
  JPY: "¥",
  HKD: "HK$",
  AED: "د.إ ",
};

export function currencySymbol(currency?: string | null): string {
  const code = (currency || "USD").trim().toUpperCase();
  return CURRENCY_SYMBOL[code] || `${code} `;
}

export function formatMoney(currency: string | null | undefined, amount: number, digits = 0): string {
  return `${currencySymbol(currency)}${Number(amount || 0).toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

/** 多币种分列，不跨币种相加冒充一个总数。 */
export function formatMoneyByCurrency(rows: Array<{ currency?: string; amount: number }>): string {
  const totals = new Map<string, number>();
  for (const row of rows) {
    const code = (row.currency || "USD").trim().toUpperCase();
    totals.set(code, (totals.get(code) || 0) + Number(row.amount || 0));
  }
  if (!totals.size) return formatMoney("USD", 0);
  return [...totals.entries()].map(([code, amount]) => formatMoney(code, amount)).join(" + ");
}
