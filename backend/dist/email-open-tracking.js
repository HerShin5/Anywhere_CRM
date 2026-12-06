/**
 * 开发信打开追踪增强版
 *
 * 参考 Kevin 视频 #30：开发信能看到客户有没有打开
 *
 * 功能：
 * - 记录打开时间、打开次数、打开设备
 * - 识别设备类型（桌面/手机/平板）
 * - 识别邮件客户端（Gmail/Outlook/Apple Mail 等）
 * - 在 CRM 客户详情页显示打开记录
 */
/**
 * 从 User-Agent 解析设备类型
 */
export function parseDeviceType(userAgent) {
    const ua = (userAgent || "").toLowerCase();
    if (!ua)
        return "unknown";
    if (/ipad|tablet|playbook|silk/i.test(ua))
        return "tablet";
    if (/mobile|iphone|ipod|android|blackberry|opera mini|iemobile/i.test(ua))
        return "mobile";
    if (/windows|macintosh|linux|x11/i.test(ua))
        return "desktop";
    return "unknown";
}
/**
 * 从 User-Agent 解析设备名称
 */
export function parseDeviceName(userAgent) {
    const ua = userAgent || "";
    if (/iphone/i.test(ua))
        return "iPhone";
    if (/ipad/i.test(ua))
        return "iPad";
    if (/android/i.test(ua)) {
        const match = ua.match(/android[^;]*;\s*([^;)]+)/i);
        return match ? `Android (${match[1].trim()})` : "Android";
    }
    if (/windows/i.test(ua))
        return "Windows PC";
    if (/macintosh|mac os/i.test(ua))
        return "Mac";
    if (/linux/i.test(ua))
        return "Linux PC";
    return "未知设备";
}
/**
 * 从 User-Agent 解析邮件客户端
 */
export function parseMailClient(userAgent) {
    const ua = userAgent || "";
    // Gmail 图片代理
    if (/googleimageproxy/i.test(ua))
        return "Gmail";
    if (/outlook/i.test(ua))
        return "Outlook";
    if (/applemail/i.test(ua))
        return "Apple Mail";
    if (/thunderbird/i.test(ua))
        return "Thunderbird";
    if (/yahoo/i.test(ua))
        return "Yahoo Mail";
    if (/foxmail/i.test(ua))
        return "Foxmail";
    // 常见的邮件客户端标识
    if (/mozilla/i.test(ua) && /windows/i.test(ua))
        return "Webmail (Windows)";
    if (/mozilla/i.test(ua) && /macintosh/i.test(ua))
        return "Webmail (Mac)";
    if (/mozilla/i.test(ua) && /iphone/i.test(ua))
        return "iPhone Mail";
    if (/mozilla/i.test(ua) && /android/i.test(ua))
        return "Android Mail";
    return "未知客户端";
}
/**
 * 解析打开记录
 */
export function parseOpenRecord(messageId, userAgent, ipAddress) {
    return {
        messageId,
        openedAt: new Date().toISOString(),
        userAgent,
        deviceType: parseDeviceType(userAgent),
        deviceName: parseDeviceName(userAgent),
        mailClient: parseMailClient(userAgent),
        ipAddress,
        openCount: 1,
    };
}
/**
 * 判断是否已读
 * 打开次数 > 0 即为已读
 */
export function isEmailOpened(openCount) {
    return openCount > 0;
}
/**
 * 计算打开率
 */
export function calculateOpenRate(openedCount, sentCount) {
    if (sentCount <= 0)
        return 0;
    return Math.round((openedCount / sentCount) * 100 * 100) / 100;
}
/**
 * 格式化打开时间显示
 * 例如：2026-12-06 15:30:45
 */
export function formatOpenTime(isoString) {
    try {
        const date = new Date(isoString);
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, "0");
        const day = String(date.getDate()).padStart(2, "0");
        const hour = String(date.getHours()).padStart(2, "0");
        const minute = String(date.getMinutes()).padStart(2, "0");
        const second = String(date.getSeconds()).padStart(2, "0");
        return `${year}-${month}-${day} ${hour}:${minute}:${second}`;
    }
    catch {
        return isoString;
    }
}
