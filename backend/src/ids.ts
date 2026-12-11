import { randomBytes } from "node:crypto";

/**
 * 止血第 3 件：不易撞的业务 ID 生成。
 *
 * 此前 56+ 处用 `c_${Date.now()}` 这类纯毫秒 ID：同一毫秒内两次创建
 * （并发请求、批量导入、循环创建）就撞主键，persistAll 整事务失败，
 * 且坏数据留在内存里毒化后续每一次落库。
 * 现在统一带 8 位随机十六进制后缀，保留时间戳前缀方便排查与排序。
 */
export function randomIdSuffix(): string {
  return randomBytes(4).toString("hex");
}

export function newId(prefix: string): string {
  return `${prefix}_${Date.now()}_${randomIdSuffix()}`;
}
