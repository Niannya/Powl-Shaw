/**
 * Centralized UI copy for the Time Machine entrance (`/`) and the read-only
 * retro WordPress 5.8 archive (`/past/**`), trimmed of synthetic filler copy
 * per `docs/specs/time-machine/design.md §6.6`.
 */
export const TIME_MACHINE_COPY = Object.freeze({
  prologue: Object.freeze({
    triggerLabel: "回到过去",
    triggerAriaLabel: "时间机器：回到过去（访问破晓旧站）",
    triggerArmedHint: "再次点击进入旧站，按 Esc 取消",
    warpingAnnouncement: "正在回到过去……",
  }),
  returnAnchor: Object.freeze({
    idleLabel: "时间机器",
    activeLabel: "穿越未来",
    ariaLabel: "时间机器：穿越未来（返回破晓新站扉页）",
    armedHint: "再次点击返回新站扉页",
    warpingAnnouncement: "正在穿越未来……",
  }),
  site: Object.freeze({
    title: "破晓：海纳阎锡山",
    tagline: "漫无止境的夏日活动",
    pageTitleSuffix: "破晓：海纳阎锡山",
    description: "破晓：海纳阎锡山 — 漫无止境的夏日活动",
    colophon: "破晓：海纳阎锡山 · paulshaw.scusfa.com",
  }),
  nav: Object.freeze({
    ariaLabel: "旧站主导航",
    home: "首页",
    mainEditions: "历届正赛",
    specialEvents: "常规活动",
    uncategorized: "未分类",
    privacyPolicy: "隐私政策",
    mobileMenuToggle: "菜单",
    mobileMenuClose: "收起菜单",
  }),
  sidebar: Object.freeze({
    searchHeading: "搜索",
    searchPlaceholder: "搜索",
    searchButton: "搜索",
    searchAriaLabel: "搜索旧站文章",
    categoriesHeading: "分类目录",
    recentPostsHeading: "近期文章",
    recentCommentsHeading: "近期评论",
    archivesHeading: "文章归档",
    commentOnPrefix: "发表在",
    emptyRecentPosts: "暂无文章。",
    emptyRecentComments: "暂无评论。",
    emptyArchives: "暂无归档。",
    emptyCategories: "暂无分类。",
    olderArchivesLabel: "查看更早月份",
  }),
  feed: Object.freeze({
    homeHeading: "最新文章",
    searchHeadingPrefix: "搜索结果：",
    categoryHeadingPrefix: "分类：",
    archiveHeadingPrefix: "月度归档：",
    continueReading: "继续阅读 →",
    bylineFallback: "佚名",
    blindDatePlaceholder: "匿名期",
    commentCountZero: "暂无评论",
    commentCountSuffix: "条评论",
    uncategorizedLabel: "未分类",
    prevPage: "← 上一页",
    nextPage: "下一页 →",
    paginationAriaLabel: "文章列表分页",
    emptyFeed: "暂无文章。",
    emptyCategory: "此分类下暂无文章。",
    emptyArchive: "该月份暂无文章。",
    emptySearch: "未找到匹配的文章。",
    backToPastHome: "返回首页",
  }),
  post: Object.freeze({
    breadcrumbHome: "首页",
    postedOn: "发表于",
    postedBy: "作者",
    postedIn: "分类",
    chaptersHeading: "章节目录",
    chapterPrefix: "当前章节：",
    pdfNoticeTitle: "PDF 排版稿件",
    pdfNoticeBody: "如需查看完整 PDF 页面，请前往新站阅读页。",
    openInNewSite: "前往新站阅读 →",
    prevPostLabel: "上一篇",
    nextPostLabel: "下一篇",
    commentsHeading: "评论",
    commentsCountSuffix: "条回应",
    commentsEmpty: "目前尚无评论。",
    openOriginalLink: "前往新站阅读原页 →",
    replyPrefix: "回复",
  }),
  taxonomy: Object.freeze({
    friendshipLabel: "友谊赛",
    originalsBucketLabel: "原稿",
    draftsBucketLabel: "活动稿",
    uncategorizedLabel: "未分类",
  }),
  states: Object.freeze({
    notFoundTitle: "未找到页面（404）",
    notFoundBody: "请求的页面不存在。",
    errorTitle: "页面暂时无法加载",
    errorBody: "读取数据时遇到临时问题，请稍后重试。",
    retryAction: "重新加载",
  }),
  privacyPolicy: Object.freeze({
    title: "隐私政策",
    sections: Object.freeze([
      Object.freeze({
        heading: "我们是谁",
        paragraphs: Object.freeze([
          "这里是四川大学科幻协会的官方网站，我们的网站地址是：https://paulshaw.scusfa.com。",
        ]),
      }),
      Object.freeze({
        heading: "评论",
        paragraphs: Object.freeze([
          "当访客留下评论时，我们会收集评论表单所显示的数据，和访客的IP地址及浏览器的user agent字符串来帮助检查垃圾评论。",
          "由您的电子邮件地址所生成的匿名化字符串（又称为哈希）可能会被提供给Gravatar服务确认您是否有使用该服务。在您的评论获批准后，您的资料图片将在您的评论旁公开展示。",
        ]),
      }),
      Object.freeze({
        heading: "媒体",
        paragraphs: Object.freeze([
          "如果您向此网站上传图片，您应当避免上传那些有嵌入地理位置信息（EXIF GPS）的图片。此网站的访客将可以下载并提取此网站的图片中的位置信息。",
        ]),
      }),
      Object.freeze({
        heading: "Cookies",
        paragraphs: Object.freeze([
          "如果您在我们的站点上留下评论，您可以选择用cookies保存您的姓名、电子邮件地址和网站。这是通过让您可以不用在评论时再次填写相关内容而向您提供方便。这些cookies会保留一年。",
          "如果您访问我们的登录页，我们会设置一个临时的cookie来确认您的浏览器是否接受cookies。此cookie不包含个人数据，且会在您关闭浏览器时被丢弃。",
        ]),
      }),
      Object.freeze({
        heading: "我们保留多久您的信息",
        paragraphs: Object.freeze([
          "如果您留下评论，评论和其元数据将被无限期保存。我们这样做以便能识别并自动批准任何后续评论，而不用将这些后续评论加入待审队列。",
          "对于本网站的注册用户，我们也会保存用户在个人资料中提供的个人信息。所有用户可以在任何时候查看、编辑或删除他们的个人信息（除了不能变更用户名外）、站点管理员也可以查看及编辑那些信息。",
        ]),
      }),
    ]),
  }),
});
