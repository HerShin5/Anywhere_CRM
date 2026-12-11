// 时区“今天”边界回归：上海凌晨 0–8 点不能再差一天。
// 固定时钟，不依赖真实时间与运行机器时区。
import assert from "node:assert/strict";
import { addDaysToDateKey, monthEndDateKey, shanghaiDateKey, shanghaiDateKeyPlusDays, shanghaiToday, shanghaiWallDateTimeToIso } from "./local-date.js";

// 上海 2026-12-11 00:30 = UTC 2026-12-10 16:30：旧写法给 12-10，必须给 12-11。
assert.equal(shanghaiToday(new Date("2026-12-10T16:30:00.000Z")), "2026-12-11", "上海凌晨 00:30 的今天应是当天");
assert.equal(new Date("2026-12-10T16:30:00.000Z").toISOString().slice(0, 10), "2026-12-10", "对照：UTC 日期确实差一天");
// 上海 07:59 仍是当天，23:59 仍是当天，次日 00:00 翻日。
assert.equal(shanghaiDateKey("2026-12-10T23:59:00.000Z"), "2026-12-11", "上海 07:59");
assert.equal(shanghaiDateKey("2026-12-11T15:59:00.000Z"), "2026-12-11", "上海 23:59");
assert.equal(shanghaiDateKey("2026-12-11T16:00:00.000Z"), "2026-12-12", "上海次日 00:00");
// 带偏移的时间戳按上海换算；纯日期与无时区本地时间按字面取。
assert.equal(shanghaiDateKey("2026-12-11T00:30:00+08:00"), "2026-12-11");
assert.equal(shanghaiDateKey("2026-12-11"), "2026-12-11");
assert.equal(shanghaiDateKey("2026-12-11 00:30:00"), "2026-12-11");
assert.equal(shanghaiDateKey(""), "");
assert.equal(shanghaiDateKey("not-a-date"), "");
// 加减天数跨月/跨年/闰年。
assert.equal(shanghaiDateKeyPlusDays(2, new Date("2026-12-10T16:30:00.000Z")), "2026-12-13", "上海 12-11 两天后");
assert.equal(addDaysToDateKey("2026-12-31", 1), "2027-01-01");
assert.equal(addDaysToDateKey("2026-03-01", -1), "2026-02-28");
assert.equal(addDaysToDateKey("2028-02-28", 1), "2028-02-29", "闰年");
assert.equal(addDaysToDateKey("", 1), "");
assert.equal(monthEndDateKey("2026-12-11"), "2026-12-31");
assert.equal(monthEndDateKey("2028-02-10"), "2028-02-29", "闰年 2 月");
assert.equal(monthEndDateKey(""), "");

// NOW(3) 上海墙钟 → UTC ISO：巡检现场 21:58 不能变次日 05:58。
// 字符串墙钟与 mysql2 解析出的 Date（本地字段=墙钟）两种入参都要对，
// 且不依赖运行机器时区：用本地字段构造 Date 模拟 mysql2 的解析结果。
assert.equal(shanghaiWallDateTimeToIso("2026-12-11 21:58:00.000"), "2026-12-11T13:58:00.000Z", "上海 21:58 = UTC 13:58 同日");
assert.equal(shanghaiWallDateTimeToIso(new Date(2026, 11, 11, 21, 58, 0)), "2026-12-11T13:58:00.000Z", "Date 本地字段为墙钟时同样换算一次");
assert.equal(shanghaiWallDateTimeToIso("2026-12-12 00:30:00"), "2026-12-11T16:30:00.000Z", "上海凌晨跨日回退到 UTC 前一天");
assert.equal(shanghaiWallDateTimeToIso("2026-12-11T13:58:00.000Z"), "2026-12-11T13:58:00.000Z", "带 Z 已是真实时刻，不再换算");
assert.equal(shanghaiWallDateTimeToIso(""), "");
assert.equal(shanghaiWallDateTimeToIso(null), "");
assert.equal(shanghaiWallDateTimeToIso("not-a-date"), "");

console.log("local-date-test: 上海凌晨边界、墙钟换算与日历运算全部通过");
