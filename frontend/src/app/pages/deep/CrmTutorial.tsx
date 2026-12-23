/**
 * CRM 使用教程（2026-12-23，大哥要求放平台运营里）。
 * 每个地方讲清三件事：用于什么、怎么用、作用是什么；未开通如实标注。
 * 目录点击滚动定位（hash 路由下不用锚点链接，避免改路由），顶部搜索过滤章节。
 */
import { useMemo, useRef, useState } from "react";
import { EmptyState, Input } from "../../components/ui";
import "./CrmTutorial.css";

interface Section {
  id: string;
  group: string;
  title: string;
  purpose: string;
  steps: string[];
  effect: string;
  note?: string;
}

const SECTIONS: Section[] = [
  { id: "flow", group: "先看这里", title: "一条主线走完整个 CRM", purpose: "不知道从哪下手时，照这条线走就不会乱。", steps: ["早上打开仪表盘，看今日待办、逾期和待回复，先处理最急的。", "新客户先进线索或 WhatsApp 聊，聊得差不多了转成客户。", "有明确意向就建商机，按阶段一步步推进。", "每次聊完记跟进、建下一次待办，不靠脑子记。", "成交后建订单、发货、走单据审批、记回款，最后在报表里看结果。"], effect: "每个客户走到哪一步、下一步谁来做、什么时候做，系统里都看得见。" },
  { id: "dashboard", group: "日常", title: "仪表盘", purpose: "每天打开先看这里，知道今天先干什么。", steps: ["看今日待办、已逾期、待回复和关键数字。", "点卡片或模块可跳到对应列表处理。", "模块可以拖拽排布、从模块库增删，按自己习惯摆。"], effect: "不用逐页翻，一屏看清今天的活和风险。" },
  { id: "leads", group: "获客", title: "线索", purpose: "还没确认意向的潜在客户先放这里，别和正式客户混。", steps: ["新建线索填公司、联系人、来源和联系方式。", "跟进后更新状态；确认有意向就转客户。", "没意向的标记原因，方便以后复盘渠道质量。"], effect: "把「只是问问」和「真客户」分开，销售精力花在对的人身上。" },
  { id: "customers", group: "获客", title: "客户与客户公池", purpose: "正式客户档案：公司、联系人、跟进记录、商机订单都在一处。", steps: ["新建客户填公司和联系人，标签用来分类。", "点进客户详情看时间线，聊完记一条跟进。", "长期没人跟的客户进公池，其他人可以领取继续跟。"], effect: "换人接手也不丢上下文，客户历史一条线看完。" },
  { id: "whatsapp", group: "获客", title: "WhatsApp", purpose: "在 CRM 里直接和客户 WhatsApp 聊天，记录自动留档。", steps: ["账号页扫码登录自己的 WhatsApp，可同时登多个账号。", "会话列表点开聊天，右侧能看客户资料和待办。", "新号码来消息可在联系人页打开自动建档，自动生成客户。", "翻译、快捷回复、自动化在对应页签里设置。"], effect: "聊天不再散在手机里，谁聊的、聊了什么、要不要跟进都可查。", note: "用的是非官方通道，账号有被封风险，重要号码慎用；不要群发骚扰。" },
  { id: "deals", group: "销售", title: "商机", purpose: "一笔正在谈的生意：金额、阶段、预计成交时间。", steps: ["新建商机选客户、填金额币种和预计成交日。", "左侧选阶段、右侧看该阶段列表；拖一行到左侧阶段名就能推进。", "行尾「编辑」改内容，「更多」里改阶段、归档、删除。", "丢单走「更多→丢单复盘」填原因；误丢了用「重新打开」恢复。"], effect: "在途金额和卡在哪一步一目了然，丢单原因沉淀下来改进打法。" },
  { id: "todo", group: "日常", title: "待办、跟进提醒、日报、备忘", purpose: "把「下次联系」变成系统提醒，不靠记性。", steps: ["待办建任务定截止时间，可关联客户；逾期会在仪表盘标红。", "跟进提醒到点提醒联系客户。", "日报记当天做了什么、明天计划；备忘随手记。"], effect: "客户不会因为忘跟进而凉掉，主管也能看到团队在忙什么。" },
  { id: "orders", group: "成交", title: "订单、产品、供应商", purpose: "成交后把卖什么、卖多少、多少钱记成订单。", steps: ["产品先维护好名称和单价，供应商维护供货方。", "新建订单选客户、加产品明细、确认金额。", "记回款在订单里操作，回款进度自动更新。"], effect: "卖了多少、收了多少、还欠多少，一笔笔对得上。" },
  { id: "shipments", group: "成交", title: "发货", purpose: "记录货物发出：物流、单号、状态。", steps: ["从订单建发货单，填物流公司和单号。", "状态更新后客户问进度直接查。"], effect: "发货和订单对得上，售后查单不用翻聊天记录。" },
  { id: "documents", group: "成交", title: "单据与审批", purpose: "报价单、形式发票等单据生成和三方审批。", steps: ["新建单据选客户和明细，生成后提交审批。", "财务、主管、老板三方不同账号批准，不能自己批自己。", "驳回必须填原因，进度在单据上看得见。"], effect: "价格和条款有人把关，出问题能追溯谁批的。" },
  { id: "reports", group: "成交", title: "报表与排行榜", purpose: "按月看成交、漏斗和团队表现。", steps: ["选月份看成交金额、商机漏斗和转化。", "导出 Excel 拿去汇报或对账。", "排行榜看成员业绩排名。"], effect: "月底不用手工统计，经营情况一眼看清。" },
  { id: "files", group: "日常", title: "文件中心", purpose: "合同、报价、图片等文件集中存服务器。", steps: ["上传文件选分类，列表里可搜索下载。", "删除先进回收站，可恢复；彻底删除才真删服务器文件。"], effect: "文件不散在个人电脑，换设备也能找。" },
  { id: "mail", group: "获客", title: "邮件中心", purpose: "收发邮件、开发信、邮件模板和自动方案。", steps: ["先在「账号与签名」绑定邮箱（需要邮箱授权码，不是登录密码）。", "绑定后收件同步进来并自动关联客户；模板可先写好复用。", "开发信和自动方案按目标客户批量发，记得看回流。"], effect: "邮件和客户档案打通，发了什么、回了什么可追踪。", note: "未绑定邮箱前收发未开通，页面会如实标未配置，不会假装同步成功。" },
  { id: "lead-finder", group: "获客", title: "搜客、搜客清单、表单线索、地图搜商家", purpose: "主动找新客户：按关键词和地区搜商家，筛完进清单跟进。", steps: ["搜客填关键词和地区搜索，结果进搜客清单。", "清单里筛选、标注质量，合适的转线索。", "表单线索接网站表单提交；地图搜商家按地图找。"], effect: "获客有流水线：搜到、筛掉、跟进、转化，不靠运气。", note: "搜客和地图需要先配数据源密钥，未配置的源会自动跳过并标注。" },
  { id: "ai", group: "AI", title: "AI 管家、AI 配置、智能体与技能", purpose: "让 AI 帮忙翻译、写开发信、总结跟进、跑自动化任务。", steps: ["AI 配置里填模型服务地址和 Key（自己中转站即可）。", "AI 管家对话式问客户情况、让它起草内容。", "智能体和技能是可复用的自动化流程，先小范围试再放开。"], effect: "重复文字活交给 AI，人专注聊客户和做判断。", note: "未配模型时相关按钮会禁用并标未开通；AI 生成内容发出前自己过目。" },
  { id: "knowledge", group: "AI", title: "资料库、知识库训练、考试与销售训练", purpose: "产品资料、话术、培训沉淀成团队资产。", steps: ["资料库上传产品文档和案例。", "知识库训练把资料喂给 AI，让它按你的资料回答。", "考试和销售训练给新人练话术、验掌握程度。"], effect: "新人上手快，AI 回答有依据，不瞎编。" },
  { id: "competitors", group: "情报", title: "竞争对手、成功案例、问题清单、同行", purpose: "把市场情报记下来，谈单时有弹药。", steps: ["竞争对手记对方价格和打法；案例记成交故事。", "问题清单记客户常问问题和标准答法。"], effect: "团队经验不装在个人脑子里，谈判前查一下就有底。" },
  { id: "members", group: "管理", title: "成员、角色、成员授权、组织结构", purpose: "谁能看什么、能改什么，由这里控制。", steps: ["成员里建账号；角色定义权限范围（销售、主管、财务、管理员）。", "成员授权把角色给到人；销售只看自己的，主管看团队，财务看订单单据。", "角色停用后可重新启用或删除；权限矩阵核对谁有什么权。"], effect: "数据不乱看、不乱改，离职停用账号即可收回。" },
  { id: "approvals", group: "管理", title: "审批与审批设置", purpose: "需要把关的事项走流程：提交、批准或驳回。", steps: ["审批页处理待我审批的事项。", "审批设置里配流程节点；草稿没发布前不会生效，可删除。"], effect: "重要决定留痕，谁批的、为什么驳回都清楚。" },
  { id: "integration", group: "管理", title: "集成中心与企业微信", purpose: "把 CRM 和外部系统接起来：API 密钥、Google/Microsoft、企业微信。", steps: ["API 密钥新建后只显示一次，吊销后立即失效，状态列可查。", "Google/Microsoft 按页面授权连接；企业微信填回调和密钥。"], effect: "数据能进能出，和其他工具配合干活。", note: "未连接的服务表单会禁用；密钥只给可信系统，泄露立刻吊销。" },
  { id: "maintenance", group: "管理", title: "维护中心、备份、系统日志、界面开通", purpose: "系统健康和数据安全都在这里看。", steps: ["维护中心看备份状态：每天凌晨 3 点自动备份、保留 7 天。", "发系统通知给全体成员也在维护中心底部。", "系统日志查谁在什么时候改了什么；界面开通控制各角色能看到的模块。"], effect: "误删改坏能恢复到昨晚，操作有据可查，界面按角色干净。" },
  { id: "platform", group: "管理", title: "平台运营（本页）", purpose: "给别的公司开户的总控台，一般自用不用动。", steps: ["租户管理创建公司、初始化它的管理员。", "暂停租户会让该公司无法使用，操作前确认并填原因。", "支持会话读租户数据必须申请审批，全程留审计。"], effect: "多公司共用一套系统时统一管控。", note: "多公司隔离目前靠应用层，真收钱给外人用前先补强隔离和异地备份。" },
  { id: "appearance", group: "日常", title: "外观与日出至日落", purpose: "界面深浅色自动跟太阳走，晚上不刺眼。", steps: ["顶栏外观菜单选「自动」，就是日出至日落模式。", "白天浅色、日落暖橙、入夜深紫，按成都日出日落和北京时间切换。", "也可以选始终浅、始终深或跟随电脑。"], effect: "不用手动切主题，长时间看屏幕更舒服。" },
  { id: "search", group: "日常", title: "全局搜索与小技巧", purpose: "找东西最快的方法。", steps: ["按 Ctrl+K 全局搜索客户、线索、商机。", "列表搜索无果会给「清除搜索」按钮，一点恢复。", "编辑弹窗没改动时保存按钮是灰的，改了才亮，防误保存。", "页面看着是旧样子时刷新一次；按钮找不到先看首屏底部。"], effect: "少翻页、少误操作，日常效率拉满。" },
];

/**
 * 搜索同义词：正文用正式叫法，用户常按口语搜（如「深色」正文只有「深浅色/始终深」，
 * 直接匹配搜不到）。每节补常用别名，只参与搜索、不显示。
 */
const SEARCH_SYNONYMS: Record<string, string> = {
  flow: "新手 入门 怎么用 流程 主线 第一次",
  dashboard: "首页 工作台 概览 今日 待办 逾期",
  leads: "潜在客户 意向 来源 转客户",
  customers: "公池 公共池 领取 客户档案 联系人 标签 跟进记录",
  whatsapp: "WA 聊天 扫码 登录 多账号 自动建档 翻译 快捷回复 封号",
  deals: "销售机会 机会 阶段 推进 丢单 复盘 重新打开 金额 币种 在途",
  todo: "提醒 跟进提醒 日报 备忘 任务 截止 逾期 计划",
  orders: "回款 收款 欠款 产品 供应商 明细 金额",
  shipments: "物流 快递 单号 发货单 运输",
  documents: "报价单 形式发票 PI 发票 审批 驳回 三方",
  reports: "统计 导出 Excel 排行 排行榜 漏斗 转化 月报 业绩",
  files: "上传 下载 回收站 删除 恢复 附件 合同 图片",
  mail: "邮箱 邮件 开发信 模板 授权码 同步 签名 自动方案 回流",
  "lead-finder": "找客户 获客 地图 商家 表单 搜客清单 关键词 地区",
  ai: "翻译 模型 Key 密钥 中转站 智能体 技能 管家 自动回复",
  knowledge: "资料库 知识库 培训 考试 话术 题目 新人",
  competitors: "竞品 竞争对手 案例 问题 同行 情报 价格",
  members: "权限 账号 角色 授权 组织 部门 停用 离职 谁能看",
  approvals: "批准 驳回 流程 节点 草稿 发布 待审批",
  integration: "API 密钥 企微 企业微信 Google Microsoft 谷歌 微软 对接 吊销",
  maintenance: "备份 恢复 还原 日志 通知 系统通知 界面开通 模块 权限 健康 告警",
  platform: "租户 开户 公司 支持会话 暂停 运营",
  appearance: "深色 浅色 深色模式 浅色模式 夜间模式 夜晚 白天 黑天 主题 外观 日出 日落 自动 护眼 刺眼 跟随系统",
  search: "查找 快捷键 Ctrl K 全局搜索 清除搜索 刷新 旧页面",
};

export function CrmTutorial() {
  const [keyword, setKeyword] = useState("");
  const refs = useRef<Record<string, HTMLElement | null>>({});
  const visible = useMemo(() => {
    const terms = keyword.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return SECTIONS;
    return SECTIONS.filter((x) => {
      const haystack = [x.group, x.title, x.purpose, x.effect, x.note || "", SEARCH_SYNONYMS[x.id] || "", ...x.steps].join(" ").toLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
  }, [keyword]);
  const groups = useMemo(() => [...new Set(visible.map((x) => x.group))], [visible]);
  const jump = (id: string) => refs.current[id]?.scrollIntoView({ behavior: "smooth", block: "start" });

  return (
    <div className="tut">
      <div className="tut-head">
        <div>
          <h2>CRM 使用教程</h2>
          <p>每个地方讲清三件事：用于什么、怎么用、作用是什么。未开通的功能会如实标注。</p>
        </div>
        <Input value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="搜教程，如：深色、备份、商机、WhatsApp" aria-label="搜索教程" />
      </div>
      {visible.length === 0 ? (
        <EmptyState title="没有匹配的教程" hint="换个关键词试试，或清空搜索看全部。" />
      ) : (
        <div className="tut-layout">
          <nav className="tut-toc" aria-label="教程目录">
            {groups.map((g) => (
              <div key={g} className="tut-toc-group">
                <span>{g}</span>
                {visible.filter((x) => x.group === g).map((x) => (
                  <button key={x.id} type="button" onClick={() => jump(x.id)}>{x.title}</button>
                ))}
              </div>
            ))}
          </nav>
          <div className="tut-body">
            {visible.map((x) => (
              <section key={x.id} ref={(el) => { refs.current[x.id] = el; }} className="tut-card">
                <div className="tut-card-head"><span className="tut-group">{x.group}</span><h3>{x.title}</h3></div>
                <p className="tut-purpose"><strong>用于什么：</strong>{x.purpose}</p>
                <ol>{x.steps.map((st) => <li key={st}>{st}</li>)}</ol>
                <p className="tut-effect"><strong>作用：</strong>{x.effect}</p>
                {x.note && <p className="tut-note">注意：{x.note}</p>}
              </section>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
