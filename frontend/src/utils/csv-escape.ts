/**
 * CSV 公式注入防护
 *
 * P2-18 FIX (2026-12-06): CSV 导出时不转义 =、+、-、@ 开头单元格，
 * 攻击者可在用户可控字段写入 =2+5+cmd|' /C calc'!A0 这类字符串，
 * 受害管理员导出 CSV 后用 Excel 打开即执行公式。
 *
 * 修复：导出时对首字符为 = + - @ | % 的单元格加前缀单引号 '。
 *
 * 补全（2026-12-11 安全审计）：Excel 会先吃掉单元格开头的空白/控制符
 * 再判断公式，"\t=..."、"\r=..."、"\n=..."、" =..." 都能绕过只看
 * 首字符的检查；全角符号（＝＋－＠｜％）在部分表格软件里也会被
 * 归一化成公式符。两者一并拦截。
 */

/**
 * 危险开头：可选的前导空白/控制符/BOM 之后紧跟公式符（半角或全角），
 * 或单元格本身以 tab/CR/LF 开头（这类开头本身就可被用来藏公式）。
 */
const FORMULA_LEAD = /^[\s\uFEFF]*[=+\-@|%\uFF1D\uFF0B\uFF0D\uFF20\uFF5C\uFF05]/u;
const CONTROL_LEAD = /^[\t\r\n]/u;

/**
 * 转义 CSV 单元格，防止公式注入。
 * 命中危险开头时在最前面加单引号前缀（在前导空白之前，
 * 保证 Excel 把整格当文本而不是先剥空白再认公式）。
 */
export function escapeCsvCell(cell: unknown): string {
  const str = String(cell ?? "");
  if (FORMULA_LEAD.test(str) || CONTROL_LEAD.test(str)) {
    return `'${str}`;
  }
  return str;
}

/**
 * 将一行单元格转换为 CSV 行（始终带引号并转义内部引号）。
 * 调用方也应始终引号包裹，不要按内容决定包不包——含逗号/换行的
 * 单元格一旦漏包就会串列，公式符也可能落到新列开头。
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
