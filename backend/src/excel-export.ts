import ExcelJS from "exceljs";
import type { Response } from "express";

// ---------------------------------------------------------------------------
// 共享 Excel（.xlsx）导出 helper（2026-12-07，大哥要求提成/订单/经营报表都能导 Excel）。
// 用 exceljs（与前端 P1-3 的选型一致，xlsx 原包有原型污染 + ReDoS CVE，不用）。
// 调用方只给「列定义 + 行数据」，这里统一做表头样式、列宽、冻结首行。
// ---------------------------------------------------------------------------

export interface ExcelColumn {
  /** 列头中文名 */
  header: string;
  /** 行对象里的键 */
  key: string;
  /** 列宽（字符数），默认 16 */
  width?: number;
  /** 数字列：保留小数位 */
  decimals?: number;
}

export async function buildXlsxBuffer(
  sheetName: string,
  columns: ExcelColumn[],
  rows: Record<string, unknown>[]
): Promise<Buffer> {
  return buildMultiSheetXlsxBuffer([{ name: sheetName, columns, rows }]);
}

export interface ExcelSheet {
  name: string;
  columns: ExcelColumn[];
  rows: Record<string, unknown>[];
}

/** 多表 .xlsx（提成导出：明细 + 汇总两个表）。 */
export async function buildMultiSheetXlsxBuffer(sheets: ExcelSheet[]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Service CRM";
  workbook.created = new Date();
  for (const sheetDef of sheets) {
    const sheet = workbook.addWorksheet(sheetDef.name.slice(0, 31) || "Sheet1");
    sheet.columns = sheetDef.columns.map((column) => ({
      header: column.header,
      key: column.key,
      width: column.width || 16
    }));
    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true, color: { argb: "FFFFFFFF" } };
    headerRow.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFBE123C" } };
    headerRow.alignment = { vertical: "middle" };
    for (const row of sheetDef.rows) {
      const values: Record<string, unknown> = {};
      for (const column of sheetDef.columns) {
        const value = row[column.key];
        values[column.key] =
          typeof value === "number" && column.decimals !== undefined
            ? Number(value.toFixed(column.decimals))
            : value ?? "";
      }
      sheet.addRow(values);
    }
    sheet.views = [{ state: "frozen", ySplit: 1 }];
    sheet.autoFilter = { from: "A1", to: sheet.getRow(1).getCell(sheetDef.columns.length).address };
  }
  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

/** 把多表 .xlsx 以附件形式发给浏览器下载；文件名含中文时用 RFC 5987 编码。 */
export async function sendMultiSheetXlsxDownload(
  res: Response,
  filename: string,
  sheets: ExcelSheet[]
): Promise<void> {
  const buffer = await buildMultiSheetXlsxBuffer(sheets);
  const safeName = encodeURIComponent(filename);
  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  );
  res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${safeName}`);
  res.setHeader("Content-Length", String(buffer.length));
  res.send(buffer);
}

/** 把 .xlsx 以附件形式发给浏览器下载；文件名含中文时用 RFC 5987 编码。 */
export async function sendXlsxDownload(
  res: Response,
  filename: string,
  sheetName: string,
  columns: ExcelColumn[],
  rows: Record<string, unknown>[]
): Promise<void> {
  const buffer = await buildXlsxBuffer(sheetName, columns, rows);
  const safeName = encodeURIComponent(filename);
  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  );
  res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${safeName}`);
  res.setHeader("Content-Length", String(buffer.length));
  res.send(buffer);
}

/** 金额/数量统一转数字，非数字回落 0，导出表里不出现 NaN。 */
export function excelNumber(value: unknown): number {
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) ? num : 0;
}
