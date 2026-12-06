/**
 * CSV 公式注入防护
 *
 * P2-18 FIX (2026-12-06): CSV 导出时不转义 =、+、-、@ 开头单元格，
 * 攻击者可在用户可控字段写入 =2+5+cmd|' /C calc'!A0 这类字符串，
 * 受害管理员导出 CSV 后用 Excel 打开即执行公式。
 *
 * 修复：导出时对首字符为 = + - @ | % 的单元格加前缀单引号 '。
 */

/**
 * 转义 CSV 单元格，防止公式注入。
 * 如果单元格以 =、+、-、@、|、% 开头，在前面加单引号。
 */
export function escapeCsvCell(cell: unknown): string {
  const str = String(cell ?? "");
  // 如果以公式字符开头，加单引号前缀
  if (/^[=+\-@|%]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

/**
 * 将一行单元格转换为 CSV 行（带引号和转义）。
 */
export function csvRowToString(row: unknown[]): string {
  return row
    .map((cell) => `"${escapeCsvCell(cell).replace(/"/g, '""')}"`)
    .join(",");
}

/**
 * 将多行数据转换为 CSV 文本。
 */
export function rowsToCsv(rows: unknown[][]): string {
  return rows.map(csvRowToString).join("\n");
}
