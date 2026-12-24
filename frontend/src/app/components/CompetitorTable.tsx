/**
 * 竞争公司表格试点（@tanstack/react-table 8.21.3 锁版本）：
 * 列头点选排序（公司/国家/细分/威胁）、客户端分页每页 20，操作列不排序。
 * 只被 Competitors 页以 React.lazy 引入，不进主包；试点顺了再推广其他列表。
 * 搜索筛选仍在页面层（rows 已筛好），这里只管排序+分页+渲染。
 */
import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import {
  flexRender, getCoreRowModel, getPaginationRowModel, getSortedRowModel, useReactTable,
} from "@tanstack/react-table";
import type { ColumnDef, SortingState } from "@tanstack/react-table";

export interface CompetitorRow {
  id: string;
  company: string;
  country: string;
  segment: string;
  threatLevel: "high" | "medium" | "low";
  competingProducts: string;
  ourStrategy: string;
}

const THREAT_ORDER: Record<string, number> = { high: 3, medium: 2, low: 1 };

export function CompetitorTable({
  rows,
  renderThreat,
  renderActions,
}: {
  rows: CompetitorRow[];
  renderThreat: (c: CompetitorRow) => ReactNode;
  renderActions: (c: CompetitorRow) => ReactNode;
}) {
  const [sorting, setSorting] = useState<SortingState>([]);
  const columns = useMemo<ColumnDef<CompetitorRow>[]>(() => [
    { accessorKey: "company", header: "公司", cell: (ctx) => <span className="cell-primary">{ctx.getValue<string>()}</span> },
    { accessorKey: "country", header: "国家", cell: (ctx) => ctx.getValue<string>() || "—" },
    { accessorKey: "segment", header: "细分市场", cell: (ctx) => ctx.getValue<string>() || "—" },
    {
      accessorKey: "threatLevel",
      header: "威胁等级",
      sortingFn: (a, b) => (THREAT_ORDER[a.original.threatLevel] ?? 0) - (THREAT_ORDER[b.original.threatLevel] ?? 0),
      cell: (ctx) => renderThreat(ctx.row.original),
    },
    { accessorKey: "competingProducts", header: "竞争产品", cell: (ctx) => ctx.getValue<string>() || "—" },
    { accessorKey: "ourStrategy", header: "我方策略", cell: (ctx) => (ctx.getValue<string>() || "").slice(0, 40) || "—" },
    { id: "action", header: "操作", enableSorting: false, cell: (ctx) => renderActions(ctx.row.original) },
    // renderThreat/renderActions 是页面层闭包，列定义只建一次、闭包读最新 props 由页面重渲染保证
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], []);
  const table = useReactTable({
    data: rows,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    initialState: { pagination: { pageSize: 20 } },
  });
  const { pageIndex, pageSize } = table.getState().pagination;
  const total = rows.length;
  return (
    <div className="tanstack-table-wrap">
      <table className="table">
        <thead>
          {table.getHeaderGroups().map((hg) => (
            <tr key={hg.id}>
              {hg.headers.map((h) => {
                const sorted = h.column.getIsSorted();
                return (
                  <th key={h.id}>
                    {h.column.getCanSort() ? (
                      <button
                        type="button"
                        className="th-sort-btn"
                        onClick={h.column.getToggleSortingHandler()}
                        aria-label={`按${String(h.column.columnDef.header)}排序`}
                      >
                        {flexRender(h.column.columnDef.header, h.getContext())}
                        <span aria-hidden="true">{sorted === "asc" ? " ↑" : sorted === "desc" ? " ↓" : " ↕"}</span>
                      </button>
                    ) : (
                      flexRender(h.column.columnDef.header, h.getContext())
                    )}
                  </th>
                );
              })}
            </tr>
          ))}
        </thead>
        <tbody>
          {table.getRowModel().rows.map((row) => (
            <tr key={row.id}>
              {row.getVisibleCells().map((cell) => (
                <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {total > pageSize && (
        <div className="pager">
          <span>第 {pageIndex * pageSize + 1}–{Math.min(total, (pageIndex + 1) * pageSize)} 条 · 共 {total} 条</span>
          <span className="pager-btns">
            <button type="button" disabled={!table.getCanPreviousPage()} onClick={() => table.previousPage()}>上一页</button>
            <span>第 {pageIndex + 1} / {table.getPageCount()} 页</span>
            <button type="button" disabled={!table.getCanNextPage()} onClick={() => table.nextPage()}>下一页</button>
          </span>
        </div>
      )}
    </div>
  );
}
