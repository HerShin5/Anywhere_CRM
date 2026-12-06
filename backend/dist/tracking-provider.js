import { randomUUID } from "node:crypto";
/** 由运单号派生稳定指纹，用于决定该单是否会走「清关异常」剧情（约 1/7） */
function codeHash(code) {
    let h = 2166136261;
    for (let i = 0; i < code.length; i++) {
        h ^= code.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}
const HUB_BY_COURIER = {
    dhl: { origin: "上海揽收中心", transit: "莱比锡国际转运中心", dest: "目的国派送站" },
    fedex: { origin: "上海浦东操作站", transit: "孟菲斯国际枢纽", dest: "目的国派送站" },
    ups: { origin: "上海操作中心", transit: "科隆欧洲枢纽", dest: "目的国派送站" },
    sf: { origin: "深圳集散中心", transit: "武汉转运中心", dest: "目的城市分拨" },
    yto: { origin: "上海转运中心", transit: "南京转运中心", dest: "目的城市分拨" },
    zto: { origin: "上海转运中心", transit: "合肥转运中心", dest: "目的城市分拨" },
    sto: { origin: "上海转运中心", transit: "杭州转运中心", dest: "目的城市分拨" },
    yunda: { origin: "上海转运中心", transit: "苏州转运中心", dest: "目的城市分拨" },
    jd: { origin: "上海亚洲一号", transit: "武汉亚一", dest: "目的城市营业部" },
    ems: { origin: "上海邮政处理中心", transit: "北京邮件枢纽", dest: "目的城市邮政" },
    tt: { origin: "始发国揽收点", transit: "国际中转口岸", dest: "目的国派送网络" }
};
function hub(courier) {
    return HUB_BY_COURIER[courier] || { origin: "始发地揽收中心", transit: "国际中转口岸", dest: "目的国派送站" };
}
/** 里程碑（发货后小时数） */
const M = { pickup: 0, depart: 6, transit: 24, customs: 48, outForDelivery: 72, delivered: 96 };
/**
 * 模拟承运商官网轨迹。纯时间驱动 + 运单号指纹决定异常剧情，
 * 保证同一运单号每次查询结果确定、可复现，便于演示与自测。
 */
class MockCarrierGateway {
    name = "mock-carrier";
    supports() {
        return true; // 默认兜底 provider，覆盖所有承运商
    }
    async query(input) {
        const syncedAt = new Date().toISOString();
        const { courier, trackingCode, shippedAt } = input;
        const h = hub(courier);
        const hazard = codeHash(trackingCode) % 7 === 0; // ~1/7 走清关异常
        const shipped = shippedAt ? new Date(shippedAt) : new Date();
        const elapsedH = Math.max(0, (Date.now() - shipped.getTime()) / 3600000);
        const events = [];
        const at = (hAfter) => new Date(shipped.getTime() + hAfter * 3600000);
        const ev = (status, time, location, description) => events.push({ id: randomUUID(), time: time.toISOString(), status, location, description });
        ev("shipped", at(M.pickup), h.origin, `快件已揽收（运单号 ${trackingCode}）`);
        if (elapsedH >= M.depart)
            ev("in_transit", at(M.depart), h.origin, "已发出，离开揽收中心");
        if (elapsedH >= M.transit)
            ev("in_transit", at(M.transit), h.transit, "到达国际转运中心，分拣中转");
        if (hazard && elapsedH >= M.customs) {
            ev("exception", at(M.customs + 2), h.transit, "清关异常：随附单据不全，海关暂扣，待补充资料");
            return { status: "exception", events, source: "carrier", provider: `mock:${courier}`, syncedAt };
        }
        if (elapsedH >= M.customs)
            ev("in_transit", at(M.customs), h.dest, "完成清关，进入目的国派送网络");
        if (elapsedH >= M.outForDelivery)
            ev("in_transit", at(M.outForDelivery), h.dest, "快件已出库，派送中");
        if (elapsedH >= M.delivered)
            ev("delivered", at(M.delivered), h.dest, "快件已签收");
        let status = "shipped";
        if (elapsedH >= M.delivered)
            status = "delivered";
        else if (elapsedH >= M.depart)
            status = "in_transit";
        // 未录入发货时间(刚建单)保持已发货
        if (!shippedAt)
            status = "shipped";
        return { status, events, source: "carrier", provider: `mock:${courier}`, syncedAt };
    }
}
class SeventeenTrackGateway {
    name = "17track";
    supports() {
        return Boolean(process.env.TRACKING_17TRACK_TOKEN?.trim());
    }
    async request(path, payload) {
        const token = process.env.TRACKING_17TRACK_TOKEN?.trim();
        if (!token) {
            throw new Error("未配置真实物流查询 Token，请在服务器配置 TRACKING_17TRACK_TOKEN");
        }
        const response = await fetch(`https://api.17track.net/track/v2.1/${path}`, {
            method: "POST",
            headers: { "17token": token, "content-type": "application/json" },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(20_000)
        });
        const raw = await response.text();
        let data;
        try {
            data = JSON.parse(raw);
        }
        catch {
            throw new Error(`17TRACK 返回无效响应（HTTP ${response.status}）`);
        }
        if (!response.ok || data?.code !== 0) {
            const message = typeof data?.data === "string" ? data.data : `HTTP ${response.status}`;
            throw new Error(`17TRACK 查询失败：${message}`);
        }
        return data;
    }
    eventFromRaw(raw, fallbackCode) {
        const time = raw?.time_iso || raw?.time || raw?.timestamp;
        const description = String(raw?.description || raw?.event || raw?.status_name || "").trim();
        const location = String(raw?.location || raw?.city || raw?.address || "").trim();
        if (!time || (!description && !location))
            return null;
        const parsed = new Date(time);
        if (Number.isNaN(parsed.getTime()))
            return null;
        return {
            id: randomUUID(),
            time: parsed.toISOString(),
            status: this.statusFromRaw(raw),
            location: location || "承运商未提供扫描位置",
            description: description || `运单 ${fallbackCode} 有新的扫描记录`
        };
    }
    statusFromRaw(raw) {
        const value = String(raw?.status || raw?.status_name || raw?.stage || "").toLowerCase();
        if (/deliver|签收|妥投/u.test(value))
            return "delivered";
        if (/exception|expired|undeliver|返|退回|异常|失败/u.test(value))
            return "exception";
        if (/transit|pickup|outfordelivery|运输|派送|清关|揽收/u.test(value))
            return "in_transit";
        return "shipped";
    }
    eventsFromTrackInfo(trackInfo, trackingCode) {
        const rawEvents = [
            trackInfo?.latest_event,
            ...(Array.isArray(trackInfo?.tracking?.providers)
                ? trackInfo.tracking.providers.flatMap((provider) => provider?.events || [])
                : []),
            ...(Array.isArray(trackInfo?.tracking?.events) ? trackInfo.tracking.events : [])
        ];
        const seen = new Set();
        return rawEvents
            .map((item) => this.eventFromRaw(item, trackingCode))
            .filter((item) => Boolean(item))
            .filter((item) => {
            const key = `${item.time}|${item.location}|${item.description}`;
            if (seen.has(key))
                return false;
            seen.add(key);
            return true;
        })
            .sort((a, b) => a.time.localeCompare(b.time));
    }
    async query(input) {
        const syncedAt = new Date().toISOString();
        const payload = [{ number: input.trackingCode.trim() }];
        // 17TRACK requires registration before the first detail query. A duplicate
        // registration is harmless and keeps the button reliable for new numbers.
        await this.request("register", payload).catch((error) => {
            if (!/exist|重复|已注册|already/iu.test(error instanceof Error ? error.message : ""))
                throw error;
        });
        const result = await this.request("gettrackinfo", payload);
        const accepted = Array.isArray(result?.data?.accepted) ? result.data.accepted : [];
        const rejected = Array.isArray(result?.data?.rejected) ? result.data.rejected : [];
        const item = accepted.find((entry) => entry?.number === input.trackingCode.trim()) || accepted[0];
        if (!item) {
            const reason = rejected[0]?.error?.message || rejected[0]?.error?.detail || "承运商暂未返回轨迹";
            throw new Error(`17TRACK 未返回该运单轨迹：${reason}`);
        }
        const events = this.eventsFromTrackInfo(item.track_info || item, input.trackingCode);
        const latest = events.at(-1);
        const status = this.statusFromRaw(item.track_info?.latest_status || item.track_info || item);
        return {
            status: latest?.status || status,
            events,
            source: "carrier",
            provider: "17track",
            syncedAt
        };
    }
}
const REAL_PROVIDER = new SeventeenTrackGateway();
const MOCK_PROVIDER = new MockCarrierGateway();
export function getTrackingProvider(courier) {
    if (process.env.TRACKING_PROVIDER === "mock" || process.env.NODE_ENV === "test")
        return MOCK_PROVIDER;
    return REAL_PROVIDER;
}
/** 有运单号即可查询；已签收单不再被外部结果回退。 */
export function isSyncable(status, trackingCode) {
    if (!trackingCode?.trim())
        return false;
    return status !== "delivered";
}
/** 根据官网快照计算要写回发货单的字段 */
export function buildTrackingUpdate(current, snapshot) {
    return {
        status: snapshot.status,
        statusSource: "carrier",
        trackingEvents: snapshot.events,
        lastSyncedAt: snapshot.syncedAt,
        syncError: snapshot.error || "",
        estimatedArrival: snapshot.estimatedArrival || current.estimatedArrival || ""
    };
}
