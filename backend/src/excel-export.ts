import type { Response } from "express";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import XLSX from "xlsx";

// ---------------------------------------------------------------------------
// 共享 Excel（.xlsx）导出 helper（2026-12-07，订单/经营报表都能导 Excel）。
// 2026-12-11 重复库收敛：全仓 Excel 只留一套 xlsx（SheetJS 0.20.3 修复版，
// 报关单导出与单据导入本来就用它，且导入要读老 .xls，exceljs 读不了），
// exceljs 删除。SheetJS 社区版写出时会丢单元格样式与冻结首行，所以生成后
// 用已有的 fflate 解包，给表头补回品牌色样式并冻结首行，再打包——
// 导出文件外观与收敛前一致，不降级。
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

/** 多表 .xlsx（明细 + 汇总等多个表）。 */
export async function buildMultiSheetXlsxBuffer(sheets: ExcelSheet[]): Promise<Buffer> {
  const workbook = XLSX.utils.book_new();
  workbook.Props = { Author: "Service CRM", CreatedDate: new Date() };
  const usedNames = new Set<string>();
  for (const sheetDef of sheets) {
    let name = sheetDef.name.slice(0, 31) || "Sheet1";
    // SheetJS 对重名表直接抛错，exceljs 旧行为是自动改名；这里保持不抛错。
    if (usedNames.has(name)) {
      let suffix = 2;
      while (usedNames.has(`${name.slice(0, 28)} (${suffix})`)) suffix += 1;
      name = `${name.slice(0, 28)} (${suffix})`;
    }
    usedNames.add(name);
    const data: unknown[][] = [
      sheetDef.columns.map((column) => column.header),
      ...sheetDef.rows.map((row) =>
        sheetDef.columns.map((column) => {
          const value = row[column.key];
          return typeof value === "number" && column.decimals !== undefined
            ? Number(value.toFixed(column.decimals))
            : value ?? "";
        })
      )
    ];
    const sheet = XLSX.utils.aoa_to_sheet(data);
    sheet["!cols"] = sheetDef.columns.map((column) => ({ wch: column.width || 16 }));
    if (sheetDef.columns.length > 0) {
      const lastColumn = XLSX.utils.encode_col(sheetDef.columns.length - 1);
      sheet["!autofilter"] = { ref: `A1:${lastColumn}${data.length}` };
    }
    XLSX.utils.book_append_sheet(workbook, sheet, name);
  }
  const raw = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
  return applyHeaderStyleAndFreeze(raw);
}

/**
 * SheetJS 社区版丢样式与冻结：解包后在 xl/styles.xml 里追加
 * 「白字加粗 + 品牌红底」的字体/填充/样式，在每个工作表 XML 里
 * 给首行单元格套上该样式并插入冻结首行的 pane，再重新打包。
 * 任何一步对不上预期结构就原样返回未加工的包，导出功能不因美化失败而挂。
 */
function applyHeaderStyleAndFreeze(buffer: Buffer): Buffer {
  try {
    const files = unzipSync(new Uint8Array(buffer));
    const stylesPath = "xl/styles.xml";
    if (!files[stylesPath]) return buffer;
    let styles = strFromU8(files[stylesPath]);

    const fonts = styles.match(/<fonts count="(\d+)">/u);
    const fills = styles.match(/<fills count="(\d+)">/u);
    const cellXfs = styles.match(/<cellXfs count="(\d+)">/u);
    if (!fonts || !fills || !cellXfs) return buffer;
    const fontId = Number(fonts[1]);
    const fillId = Number(fills[1]);
    const headerStyleId = Number(cellXfs[1]);

    styles = styles
      .replace(/<fonts count="\d+">/u, `<fonts count="${fontId + 1}">`)
      .replace(
        "</fonts>",
        `<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>`
      )
      .replace(/<fills count="\d+">/u, `<fills count="${fillId + 1}">`)
      .replace(
        "</fills>",
        `<fill><patternFill patternType="solid"><fgColor rgb="FFBE123C"/><bgColor rgb="FFBE123C"/></patternFill></fill></fills>`
      )
      .replace(/<cellXfs count="\d+">/u, `<cellXfs count="${headerStyleId + 1}">`)
      .replace(
        "</cellXfs>",
        `<xf numFmtId="0" fontId="${fontId}" fillId="${fillId}" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf></cellXfs>`
      );
    files[stylesPath] = strToU8(styles);

    for (const filePath of Object.keys(files)) {
      if (!/^xl\/worksheets\/sheet\d+\.xml$/u.test(filePath)) continue;
      let sheetXml = strFromU8(files[filePath]!);
      // 冻结首行：sheetView 里插入 pane（SheetJS 写出的是自闭合或带 selection 的 sheetView）
      sheetXml = sheetXml.replace(
        /<sheetView([^>]*?)\/>/u,
        `<sheetView$1><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView>`
      );
      if (!sheetXml.includes('state="frozen"')) {
        sheetXml = sheetXml.replace(
          /(<sheetView[^>]*>)/u,
          `$1<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/>`
        );
      }
      // 首行单元格套表头样式（首行是表头字符串，无既有 s 属性冲突）
      sheetXml = sheetXml.replace(/<row r="1"[^>]*>(.*?)<\/row>/u, (rowXml, cells: string) =>
        rowXml.replace(
          cells,
          cells.replace(/<c r="([A-Z]+1)"(?![^>]*\ss=)/gu, `<c r="$1" s="${headerStyleId}"`)
        )
      );
      files[filePath] = strToU8(sheetXml);
    }
    return Buffer.from(zipSync(files, { level: 6, mtime: new Date("2000-01-01T00:00:00.000Z") }));
  } catch {
    return buffer;
  }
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
  res.setHeader("Content-Disposition", `attachment; filename="download.xlsx"; filename*=UTF-8''${safeName}`);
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
  res.setHeader("Content-Disposition", `attachment; filename="download.xlsx"; filename*=UTF-8''${safeName}`);
  res.setHeader("Content-Length", String(buffer.length));
  res.send(buffer);
}

/** 金额/数量统一转数字，非数字回落 0，导出表里不出现 NaN。 */
export function excelNumber(value: unknown): number {
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) ? num : 0;
}
