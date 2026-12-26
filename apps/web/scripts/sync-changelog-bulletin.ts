/**
 * Idempotent script to upsert the pinned sitewide changelog accordion bulletin (`bulletin-site-changelog`)
 * on `/home` (`bulletins` table). Keeps every other existing bulletin untouched.
 *
 * Usage:
 *   node --import ./scripts/ts-run.mjs apps/web/scripts/sync-changelog-bulletin.ts --dry-run
 *   node --import ./scripts/ts-run.mjs apps/web/scripts/sync-changelog-bulletin.ts --apply
 */
import { createLibsqlClient } from "../../../packages/db/src/client.ts";
import sanitizeHtml from "sanitize-html";

export const CHANGELOG_BULLETIN_ID = "bulletin-site-changelog";

const BULLETIN_ALLOWED_TAGS: readonly string[] = [
  "a",
  "blockquote",
  "br",
  "code",
  "del",
  "em",
  "h3",
  "h4",
  "hr",
  "ins",
  "li",
  "mark",
  "ol",
  "p",
  "pre",
  "strong",
  "ul",
];

const SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [...BULLETIN_ALLOWED_TAGS],
  allowedAttributes: { a: ["href", "rel"] },
  allowedSchemes: ["http", "https", "mailto"],
  allowedSchemesAppliedToAttributes: ["href"],
  allowProtocolRelative: false,
  enforceHtmlBoundary: true,
  disallowedTagsMode: "discard",
  transformTags: {
    a: (tagName, attribs) => {
      const href = typeof attribs["href"] === "string" ? attribs["href"].trim() : "";
      const safeHref = /^https?:\/\//i.test(href) || /^mailto:/i.test(href) || href.startsWith("#");
      const out: sanitizeHtml.Attributes = {};
      if (safeHref) out["href"] = href;
      out["rel"] = "noopener noreferrer nofollow";
      return { tagName, attribs: out };
    },
  },
};

const SUMMARY_MD = "破晓站点与客户端近期更新日志（截至 v3.0.3）";

const DETAIL_HTML = `<h3>v3.0.3（2026-12-27）</h3>
<ul>
<li><strong>应用更名为 PowlShaw</strong>，导出落款同步更新，第三栏和社区仍叫「破晓」。空书架沿用素纸底，点右上角朱砂折角即可导入。夜间可选深墨灰或 OLED 纯黑，10 套阅读纸色也已调整。共读和文库减少了嵌套边框，文库 718 篇作品的首屏筛选从 7 层减至 2 层。</li>
<li><strong>读完藏书票换上飞鸟与新月纹章</strong>，可选素白、暖纸、墨黑和浅青。无图书籍新增五种精装封面，长书名自动换行。半高排版抽屉支持实时预览，目录按层级缩进，选中文字后可用圆点菜单操作。首次阅读时的手势提示不会打断翻页。</li>
<li><strong>本地字体在三处阅读场景即时生效</strong>，支持 TTF、OTF、WOFF、WOFF2、TTC，单个文件最高 96 MiB。弱网时先显示 14 天内的列表缓存，再后台刷新。登录和设置页可测试主站连接，高级设置可切换 HTTPS 镜像。新增 WebDAV 和 S3 连接测试、手动检查更新及 Google Drive 原生授权中继。</li>
<li><strong>客户端首包降至 1 MiB 以下</strong>，3,852 项对比度检查全部通过。展厅按最近回复排序，共读封面独立加载并复核访问权限。Android 16 双 64 位正式包通过 16 KiB 内存页和权限检查，实测冷启动约 0.6 秒，测试期间未发生崩溃。</li>
</ul>
<h3>v3.0.2（2026-12-26）</h3>
<ul>
<li><strong>全平台阅读器深度升级</strong>：新增 EPUB 行内脚注气泡、宽屏右侧固定目录/笔记栏、逐段专注模式与护眼阅读计时、按书独立排版记忆、光学字体并排试排对比、目录搜章/书签/已读标记、漫画单双页与适合宽度及旋转 36% 读线保位、文库多跳一键回到查阅起点与连续回翻接上上一章末尾。</li>
<li><strong>个人书架、笔记与共读全面进化</strong>：新增全局 <code>Ctrl/⌘K</code> 搜索与 <code>?</code> 快捷键面板、书架偏好记忆与内联作者/格式筛选、书籍详情阅读历程与 <code>2:3</code> 交互封面裁切、「想读」书单抽屉、日历单日可辨认书目、隐私优先 7 日阅读节律长图报告、全部笔记三态筛选与按书章层级 Markdown 导出，以及共读长评同源校读预览。</li>
<li><strong>主站现态美学、无障碍与性能/隐私治理</strong>：精修展厅/实验室顶对齐、390px 首页标题折行、DK2 零重影、作品页 <code>纸色·A</code> 完整展示、同名去重、评议空轮次降权、装订页 <code>&lt;main&gt;</code> 与 A5 打印暗色/链接色隔离、外刊跳到正文、390px 读本恢复键避让订书机与搜索防陈旧结果；同步加固访客章节可见性、下架 OG 隔离、时光机单章拉取与有界回帖预览。</li>
<li><strong>全端分包、Rust 底层与 Android 16 原生加固</strong>：客户端主 JS 瘦身 79%（全包 <code>&lt; 500 kB</code>），精修实色弹窗、抽屉还焦与开关比例；Rust 核心加固迁移原子替换、导入器安全恢复、MOBI 流式 UTF-8、BYOS 谱系与 D94 撤书锁序；Android API 36 (16 KiB) 补齐 Keystore 容错隔离与 <code>fontScale</code> Activity 生命周期重绑。</li>
</ul>
<h3>v3.0.1（2026-12-25）</h3>
<ul>
<li><strong>根治 Android 正式包冷启动闪退与发版 DEX 门禁加固</strong>：修复 <code>v3.0.0</code> Android Release 混淆构建漏引标准 <code>proguard-android-optimize.txt</code> 导致 R8 裁除 Jackson 枚举反射方法引发的启动闪退；补齐 <code>proguard-rules.pro</code> 反射保留规则，并新增发版前 DEX 枚举/类/16 KiB 对齐自动化门禁脚本。</li>
<li><strong>五端安装包大幅瘦身与按架构分包</strong>：为 Rust Release 启用 <code>opt-level="s"</code>、Thin LTO 与符号剥离；Android 新增精简 <code>arm64-v8a</code> 正式签名安装包（由 156 MB 降至约 25 MB，网页下载默认优先匹配），同时保留瘦身后的四架构通用 APK 与 AAB；macOS 拆分为 Apple Silicon（arm64）与 Intel（x64）独立包。</li>
<li><strong>移动端阅读器真分页、手势与 Android 16 预测性返回</strong>：重构阅读器真多栏横向分页与 1:1 跟手滑动翻页，修复单点跨章问题；补齐 Android WebView 长按划词 <code>selectionchange</code> 稳态监听、横屏安全区避让、抽屉 1:1 下拉关闭手势与 Android 16 预测性返回单一状态机。</li>
<li><strong>全页面视觉与稳定性精修</strong>：恢复客户端 V3 温润圆角令牌（修复空白书架图标盒等直角退化），补齐移动端原生触控反馈与底导 12px 中文无障碍规范，清理共读空编号/假零统计、展厅空虚线印章、文库空序号与双文件选择器冲突，并加固客户端启动容错水合。</li>
</ul>
<h3>v3.0.0（2026-12-25）</h3>
<ul>
<li><strong>全平台阅读器 V3（Tauri v2 五端统一架构）正式发布</strong>：一套代码覆盖 Android / iOS / Windows / macOS / Linux，彻底移除旧版副 WebView 与网页登录回跳，直连 45 路径全原生 <code>/api/mobile/*</code> 接口与迁移 <code>0016</code>（65 表）。</li>
<li><strong>四栏分治架构与纯净零演示书架</strong>：<code>书架 / 共读 / 破晓 / 我的</code> 全原生重构，采用「破晓素纸 × 现代温润器物感」设计令牌（全仓对比度门禁 2,924 项 0 违规）；书架仅收纳导入精装电子书与已报名共读书，破晓文库仅在站内独立阅读器阅览绝不入架。</li>
<li><strong>满屏沉浸阅读器与 84px 极简悬浮划线胶囊</strong>：支持 8 格式流式导入与真封面提取、FTS5 真实全文检索与查词、扫描线重叠划线、正文共读点线气泡、WebDAV/S3 免跳转云盘同步、阅读仪表盘长图报告、应用锁与 <code>v0.3.0</code> 同包名无损覆盖升级。</li>
</ul>
<h3>v0.3.0（2026-12-25）</h3>
<ul>
<li><strong>本地优先移动阅读器 V2（App V2）上线</strong>：全新四栏直白导航（书架 / 共读 / 社区 / 我的）、单版素纸案头大笺与 <code>@container</code> 三档微腰封文库书封、夹页划词坞原位撤销、<code>&lt;=56dvh</code> 零滚动两级排版盘、角色感知极暗夜读、当月七列双编码阅读月历、三变体虚拟季刊扉页与 <code>3:4</code> 竖幅纯净活版藏书票，随包 6 族 46 枚开源字体离线可用（全仓对比度门禁扩至 2,900 项 0 违规）。</li>
<li><strong>无脚本隔离阅读核、全格式支持与原生双分区存储</strong>：采用补丁版 <code>foliate-js</code> 隔离沙箱（禁 <code>allow-scripts</code>、支持会话自动续期）与标准原生 SQLite 双物理分区 20 表（个人书架与站内账号隔离、无 SQLCipher、16 KiB 页对齐、FTS5 <code>secure-delete=1</code>）；支持 EPUB、固定版式图文 EPUB、CBZ/ZIP 漫画 0px 无白裂双页、Markdown 与 TXT 原始字节重解重绑，完整支持 Android 16 预测性返回与系统文件导出。</li>
<li><strong>全站去自动剧透锁（D93）、共读三态解耦（D94）与数据库迁移 0015（63 表）</strong>：全站移除自动章节剧透锁与长评强制折遮框，共读新章默认直接显示他人批注并提供按书记忆（切章不重置）的「隐藏批注 / 显示批注」手动开关；共读书目严分版权下架（联网即清本机正文仅留脱锚笔记）、普通软删（老成员照读）与已结营开放补报名；服务端落地迁移 <code>0015</code>（53 → 63 表）、换章修订联动、同昵称读者独立筛选、有界变更清理与 63 表加密灾备修复。</li>
<li><strong>跨模块融合与个人云盘 BYOS 同步</strong>：原生 <code>PowlShawCommunity/2</code> 限制型副容器配 100% 实色 58px 融合顶栏、两阶段合订卷离线入架、展厅随笔离线可编辑重试队列、空房间按修订精确恢复引文及共读时长/进度双向同步；个人书架支持本地 <code>.json/.md/.zip</code> 备份、可选 Google Drive / OneDrive <code>.ndjson</code> 增量同步与「两版都保留」安全冲突合并，并升级 <code>fflate</code> 至 <code>0.8.4</code>。</li>
</ul>
<h3>v0.2.12（2026-12-23）</h3>
<ul>
<li><strong>扉页双入口重构（K1-C）</strong>：主入口更名为「Fly Me To The Dawn」，次入口由「空房间」改为「共读室」（直达 <code>/reading</code>），精密对齐中英字体高度与字重（Newsreader 480 / 16px × 思源宋体 600 / 16px），修复菱标垂直居中并新增悬停/聚焦时文字与菱标同步变红效果。</li>
<li><strong>纯黑深色模式全面修复（DK2）与日间对比度微调（L1）</strong>：大幅改善纯黑底色下的模块辨识度——拉升纸面/面板/悬停层次、中性化边框、修复弹窗遮罩泛白、增强暗色阴影与浮层外轮廓、补齐阅读器纯黑纸边线与评议丝线/共读矩阵/批注虚线/暗色黑幕/全局占位字对比度；同步更新离线壳（<code>sw.js v5</code>）与移动端原生底色（1,118 项对比度校验 0 违规）。日间浅色模式仅微微拉高纯白书页与页底对比。</li>
<li><strong>管理后台崩溃与全仓隐患修复</strong>：根治 <code>/desk/admin</code> 与 <code>/search</code> 的 Turso SQL <code>ORDER BY</code> 解析错误及登录限流参数错配（新增严格 SQL 回归守卫）；同步修复后台归属笔名串号、禁止自动分配独立笔名、策展台表格导入校对、代收稿畸形 JSON、邀请码日期溢出、切书竞态、文案保存失败回滚与共读时长时钟偏移阻断翻章等问题。</li>
<li><strong>首页「最近评论」齐边对齐与展厅同款悬浮（RC1）</strong>：左右板块题头锁定同高实现上沿像素级齐平，摘录改用正文宋体，悬停对齐展厅 2px 竖脊与篇名左起朱砂扫线效果（兼容减弱动效设置）。</li>
<li><strong>错误文案更新、公告双区重构（BL1）与极简公告后台</strong>：错误页文案更新为「此门不能从这一侧打开」/「当前入口未加载，请重试或返回首页。」；独立 <code>/bulletins</code> 页常驻「站务公告」与「更新日志」双区（置顶事务同阶高亮、按北京时间年份分组）；公告后台精简为双栏发布台，支持 2 字段快速发布、防并发覆盖一键置顶、加粗/列表/链接实时渲染与预览、定时选项折叠及更新日志独立收纳。</li>
</ul>
<h3>v0.2.11（2026-12-23）</h3>
<ul>
<li><strong>Turso 数据库读/写行深度治理</strong>：文学时钟接入小时级目录缓存并暂停后台页签轮询；修复全仓 4 处 <code>json_each</code> 连接顺序、策展台活动票数相关子查询、作者主页评议双扫与随机推荐全表扫描；搜索联想调优为 380ms / ≥2 字防抖（按回车仍完整支持单字检索）；新增迁移 0014 精准部分索引并将共读进度同步合批，大幅降低日常数据库消耗。</li>
<li><strong>共读进度表新增阅读时长统计</strong>：仅计入阅读室前台活跃停留时长并多页签去重，搭车合批同步零额外查询；进度矩阵新增独立等宽「阅读时长」列与顶栏「我的阅读」胶囊，严守已报名成员私有可见边界。</li>
<li><strong>全站宣纸微光板面（S3-A）与夜间温润墨砚（N1）</strong>：保留四套高明度轻盈页底，将卡片柔化为同温宣白/素瓷/玉白并配顶部微光与两段轻纸影；夜间四套墨砚去浊提纯并同步至离线壳与移动端原生启动底色（840 项对比度校验 0 违规）。</li>
<li><strong>首页「最近评论」配色与移动端齐边优化</strong>：移除冷靛青色块，改为与左侧目录同亮同温的纸页卡片与清晰的静/动朱砂对比；移动端移除粗左竖边，与上方板块严格齐边并默认展示 3 条可展开。</li>
<li><strong>公告板块重构与独立全部公告页</strong>：首页置顶公告（更新日志与置顶站务公告享同阶视觉层级）采用素纸单行齐整首卡与版本时间轴清晰差分；新增独立 <code>/bulletins</code> 居中单栏全部公告页（首页与页脚双入口，全部文案支持后台文案管理台编辑）。</li>
<li><strong>时光机「穿越未来」展开修复</strong>：修复旧站右上角「时间机器」绝对定位宽度塌陷，恢复悬停/轻触原位向左平滑浮展「· 穿越未来 →」（零抖动）。</li>
</ul>
<h3>v0.2.10（2026-12-22）</h3>
<ul>
<li><strong>书摘分享实时预览</strong>：重构绘制管线，切换版式与排版选项当帧同步重绘样图，手机端固定预览区便于边调边看，并在字体开关旁标示当前生效阅读字体。</li>
<li><strong>Android 复制图片与选文浮条重构</strong>：Android 10+ 改用单槽 MediaStore 公共图片 URI（自动替换旧槽位不占相册）配合显式包授权与 FileProvider 降级，解决 QQ / 微信确认发送剪贴板图片失效问题；选文浮条重构为底部双层纤窄刊笺条，单行等分不折行。</li>
<li><strong>时光机展开与安全区修复</strong>：/past 右上角「时间机器」锁定占位原位向左浮展（零抖动），补齐顶部状态栏安全区。</li>
<li><strong>首页「最近评论」板块</strong>：桌面端倒悬塔尖下方右侧吸顶呈现靛青眉批卡片，移动端置于「近期新作」与「历年破晓」之间，聚合公开作品评论、展厅回复与评议附言（严格隔离 D85 评议临时别名、黑幕剧透与非公开内容）。</li>
<li><strong>全面移除盲审规则并精简热路径</strong>：移除全仓已无存量数据的盲审封存、未揭面拦截、利益冲突锁定、SHA-256 邻篇乱序、双步揭面与匿名评论入口，保留 draft / pending_review / members_only、永久地址、已认领笔名保护、共读防剧透锁、黑幕剧透与评议隐私隔离。</li>
<li><strong>统一置顶更新日志</strong>：后续每次版本发版均在本条置顶公告中持续修订记录。</li>
</ul>
<h3>v0.2.9（2026-12-22）</h3>
<ul>
<li>顶栏「共读」下拉与目录抽屉实时展示当期共读中/招募中书目直达阅读页。</li>
<li>全站阅读字体切换（6 款开源按需分片 + 系统黑/宋体）与纯本地 IndexedDB 字体导入（零上传）。</li>
<li>书摘图重构为素纸刊页、朱砂批笺、墨砚夜读、青瓷清笺 4 套横排版式，新增避头尾推落、跟随阅读字体与首行缩进两字开关。</li>
<li>合入 PR #1 Android WebView 崩溃恢复、离线阅读器净化与外观双向同步，并瘦身 Vercel 函数包。</li>
</ul>
<h3>v0.2.8（2026-12-22）</h3>
<ul>
<li>目录抽屉折叠实验室子项；阅读顶栏三档响应式去重并外置独立隐藏钮（^ / v）。</li>
<li>重构跨段/诗歌/注音选区提取，书摘上限放宽至共读 900 字 / 作品与文章 1500 字，覆盖全站多阅读面并新增双端原生剪贴板插件。</li>
</ul>
<h3>v0.2.7（2026-12-21）</h3>
<ul>
<li>展厅重构（迁移 0013）：FOLIOS 专管个人合集并落地三阶摘要，THREADS 合并统一「清单」，支持全板块原位一键置顶。</li>
<li>提问箱拆分账号昵称与公开笔名双选择器、两级联动问作品与一键问整场活动创作谈；共读室升级双轨进度记忆。</li>
</ul>
<h3>v0.2.6（2026-12-20）</h3>
<ul>
<li>安装包下载接入 R2 指纹镜像 307 直连保留真实 Content-Length 与断点续传；Android 端交接系统完整浏览器下载根治 Custom Tab 卡死。</li>
</ul>
<h3>v0.2.5（2026-12-20）</h3>
<ul>
<li>国内直连与弱网专项优化（同源下载、/api/ping、SW v4）；完成迁移 0012 热路径索引与数据库深度治理、全站检索重构、提问箱选人及跨账号离线隔离。</li>
</ul>`;

function sanitize(html: string): string {
  return sanitizeHtml(html, SANITIZE_OPTIONS).trim();
}

async function main() {
  const apply = process.argv.includes("--apply");
  const dryRun = process.argv.includes("--dry-run") || !apply;
  const url = process.env["TURSO_DATABASE_URL"] || process.env["DATABASE_URL"];
  const authToken = process.env["TURSO_AUTH_TOKEN"] || process.env["DATABASE_AUTH_TOKEN"];
  if (!url) {
    throw new Error("Missing TURSO_DATABASE_URL / DATABASE_URL");
  }
  const client = createLibsqlClient(authToken ? { url, authToken } : { url });
  const bodyHtml = sanitize(`<p>${SUMMARY_MD}</p>`);
  const detailHtml = sanitize(DETAIL_HTML);
  const publishedAt = new Date().toISOString();

  const adminRes = await client.execute({
    sql: "SELECT id FROM users WHERE role = 'admin' AND status = 'active' AND is_active = 1 ORDER BY created_at ASC LIMIT 1",
    args: [],
  });
  const adminId = adminRes.rows[0]?.["id"];
  if (typeof adminId !== "string" || !adminId) {
    throw new Error("No active admin user found to attribute changelog bulletin");
  }

  const existing = await client.execute({
    sql: "SELECT id, is_pinned, published_at, body_md FROM bulletins WHERE id = ? LIMIT 1",
    args: [CHANGELOG_BULLETIN_ID],
  });

  if (dryRun) {
    console.log(
      JSON.stringify(
        {
          mode: "dry-run",
          id: CHANGELOG_BULLETIN_ID,
          exists: existing.rows.length > 0,
          adminId,
          bodyHtmlLength: bodyHtml.length,
          detailHtmlLength: detailHtml.length,
          publishedAt,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (existing.rows.length > 0) {
    await client.execute({
      sql: `UPDATE bulletins
               SET body_md = ?, body_html = ?, detail_markdown = ?, detail_html = ?,
                   author_user_id = ?, is_pinned = 1, published_at = ?
             WHERE id = ?`,
      args: [
        SUMMARY_MD,
        bodyHtml,
        DETAIL_HTML,
        detailHtml,
        adminId,
        publishedAt,
        CHANGELOG_BULLETIN_ID,
      ],
    });
  } else {
    await client.execute({
      sql: `INSERT INTO bulletins
              (id, body_md, body_html, detail_markdown, detail_html, author_user_id,
               is_pinned, published_at, created_at)
            VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      args: [
        CHANGELOG_BULLETIN_ID,
        SUMMARY_MD,
        bodyHtml,
        DETAIL_HTML,
        detailHtml,
        adminId,
        publishedAt,
        publishedAt,
      ],
    });
  }

  const after = await client.execute({
    sql: "SELECT id, is_pinned, published_at, body_md FROM bulletins ORDER BY is_pinned DESC, published_at DESC LIMIT 8",
    args: [],
  });
  console.log(
    JSON.stringify(
      { mode: "applied", totalTopBulletins: after.rows.length, rows: after.rows },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
