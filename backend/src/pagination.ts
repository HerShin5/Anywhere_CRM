/**
 * 核心列表分页工具（治理第3批）。
 *
 * 兼容策略：opt-in 分页——调用方传了 page 或 pageSize 才切页；
 * 不带参数的老调用方（插件 / Agent 接口 / 前端下拉与看板）仍拿全量，
 * 响应结构不变，只多带 total/page/pageSize/totalPages 元信息，
 * 不会因为这次治理被静默截断。已经默认分页的接口（订单、已关闭商机、
 * 文件 limit/offset）保持原默认行为，只统一参数清洗（NaN/负数/超上限）。
 *
 * 调用方必须先做权限过滤与搜索/筛选，再分页；total 是过滤后的总数。
 */
export interface ParsedPagination {
  /** 是否显式请求了分页（opt-in 模式下为 false 表示返回全量） */
  paginated: boolean;
  page: number;
  pageSize: number;
}

export interface PaginationOptions {
  /** opt-in：不带 page/pageSize 时不切页（默认 true） */
  optIn?: boolean;
  defaultPageSize?: number;
  maxPageSize?: number;
  minPageSize?: number;
}

function cleanInt(raw: unknown, fallback: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.floor(n);
}

export function parsePagination(
  query: Record<string, unknown>,
  options: PaginationOptions = {}
): ParsedPagination {
  const optIn = options.optIn ?? true;
  const defaultPageSize = options.defaultPageSize ?? 20;
  const maxPageSize = options.maxPageSize ?? 100;
  const minPageSize = options.minPageSize ?? 1;
  const hasPage = query.page !== undefined && query.page !== "";
  const hasPageSize = query.pageSize !== undefined && query.pageSize !== "";
  const page = Math.max(1, cleanInt(query.page, 1));
  const pageSize = Math.min(
    maxPageSize,
    Math.max(minPageSize, cleanInt(query.pageSize, defaultPageSize))
  );
  return { paginated: optIn ? hasPage || hasPageSize : true, page, pageSize };
}

export interface PageResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/**
 * 对已完成权限过滤+筛选的有序列表切页。
 * 超页（page 大于总页数）返回空 items 并保留请求的 page，total 照常，
 * 前端据此可回退到最后一页；不悄悄夹到最后一页，避免调用方误判数据位置。
 * 未请求分页时返回全量，page=1、pageSize=total（空列表时 pageSize 为默认值）。
 */
export function paginate<T>(list: T[], parsed: ParsedPagination): PageResult<T> {
  const total = list.length;
  if (!parsed.paginated) {
    return {
      items: list,
      total,
      page: 1,
      pageSize: total || parsed.pageSize,
      totalPages: total === 0 ? 0 : 1
    };
  }
  const { page, pageSize } = parsed;
  const start = (page - 1) * pageSize;
  return {
    items: list.slice(start, start + pageSize),
    total,
    page,
    pageSize,
    totalPages: Math.ceil(total / pageSize)
  };
}

/** 分页元信息（拼进各接口原有响应字段，旧字段一律保留） */
export function pageMeta<T>(result: PageResult<T>) {
  return {
    total: result.total,
    page: result.page,
    pageSize: result.pageSize,
    totalPages: result.totalPages
  };
}
