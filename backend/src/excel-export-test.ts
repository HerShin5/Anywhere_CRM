import assert from "node:assert/strict";
import { strFromU8, unzipSync } from "fflate";
import XLSX from "xlsx";
import { buildMultiSheetXlsxBuffer, buildXlsxBuffer, excelNumber } from "./excel-export.js";

// 重复库收敛（2026-12-11）回归：exceljs 删除后导出改走 xlsx + fflate 补样式，
// 必须保住：多表、表头品牌色样式、冻结首行、列宽、自动筛选、小数位、空值。

const buffer = await buildMultiSheetXlsxBuffer([
  {
    name: "明细",
    columns: [
      { header: "客户", key: "customer", width: 24 },
      { header: "金额", key: "amount", width: 14, decimals: 2 },
      { header: "备注", key: "note" }
    ],
    rows: [
      { customer: "甲公司", amount: 1234.567, note: null },
      { customer: "乙公司", amount: 8, note: "已付" }
    ]
  },
  {
    name: "汇总",
    columns: [{ header: "合计", key: "total", decimals: 2 }],
    rows: [{ total: 1242.567 }]
  }
]);

const workbook = XLSX.read(buffer, { type: "buffer" });
assert.deepEqual(workbook.SheetNames, ["明细", "汇总"]);
const detail = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets["明细"]!, { header: 1 });
assert.deepEqual(detail[0], ["客户", "金额", "备注"]);
assert.deepEqual(detail[1], ["甲公司", 1234.57, ""]);
assert.deepEqual(detail[2], ["乙公司", 8, "已付"]);

const files = unzipSync(new Uint8Array(buffer));
const styles = strFromU8(files["xl/styles.xml"]!);
assert.match(styles, /FFBE123C/u, "表头品牌红底样式必须在 styles.xml 里");
assert.match(styles, /<b\/>/u, "表头加粗必须在 styles.xml 里");
for (const sheetPath of ["xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"]) {
  const sheetXml = strFromU8(files[sheetPath]!);
  assert.match(sheetXml, /<pane ySplit="1"[^>]*state="frozen"\/>/u, `${sheetPath} 必须冻结首行`);
  assert.match(sheetXml, /<c r="A1" s="\d+"/u, `${sheetPath} 表头单元格必须套样式`);
  assert.match(sheetXml, /<autoFilter ref="A1:/u, `${sheetPath} 必须有自动筛选`);
}
assert.match(strFromU8(files["xl/worksheets/sheet1.xml"]!), /width="24/u, "列宽必须保留");

// 单表入口与重名表不抛错（旧 exceljs 行为）
const single = await buildXlsxBuffer("订单", [{ header: "单号", key: "no" }], [{ no: "SO-1" }]);
assert.deepEqual(XLSX.read(single, { type: "buffer" }).SheetNames, ["订单"]);
const dup = await buildMultiSheetXlsxBuffer([
  { name: "表", columns: [{ header: "a", key: "a" }], rows: [] },
  { name: "表", columns: [{ header: "a", key: "a" }], rows: [] }
]);
assert.equal(XLSX.read(dup, { type: "buffer" }).SheetNames.length, 2);

assert.equal(excelNumber("12.5"), 12.5);
assert.equal(excelNumber("不是数字"), 0);

console.log("excel-export-test ok");
