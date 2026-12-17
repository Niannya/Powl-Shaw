/**
 * Centralized UI copy for the Time Machine entrance (`/`) and the read-only
 * classic WordPress 5.8 retro archive (`/past/**`).
 */
export const TIME_MACHINE_COPY = Object.freeze({
  prologue: Object.freeze({
    triggerLabel: "回到过去",
    triggerAriaLabel: "时间机器：回到过去（访问破晓旧站存档镜像）",
    triggerArmedHint: "再次点击进入旧站，按 Esc 取消",
    warpingAnnouncement: "正在启动时间机器，前往旧站……",
  }),
  returnAnchor: Object.freeze({
    idleLabel: "时间机器",
    activeLabel: "穿越未来",
    ariaLabel: "时间机器：穿越未来（返回破晓新站扉页）",
    armedHint: "再次点击返回新站扉页",
    warpingAnnouncement: "正在穿越未来，返回破晓新站扉页……",
  }),
  site: Object.freeze({
    title: "破晓：海纳阎锡山",
    tagline: "漫无止境的夏日活动",
    pageTitleSuffix: "破晓：海纳阎锡山",
    description: "破晓写作组 2021 WordPress 旧站风貌复古镜像，实时映射全站公开作品与历届分类。",
    colophon: "自豪地采用 WordPress 复古风貌复刻 · 原站存档 paulshaw.scusfa.com (2021)",
    colophonNote: "当前处于只读旧站镜像，所有公开正赛、活动与作品数据均与现网实时同步。",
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
    searchPlaceholder: "搜索……",
    searchButton: "搜索",
    searchAriaLabel: "搜索旧站文章",
    categoriesHeading: "分类目录",
    recentPostsHeading: "近期文章",
    recentCommentsHeading: "近期评论",
    archivesHeading: "文章归档",
    commentOnPrefix: "发表在",
    emptyRecentPosts: "暂无公开文章。",
    emptyRecentComments: "暂无评论。",
    emptyArchives: "暂无归档记录。",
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
    blindDatePlaceholder: "盲审匿名期",
    commentCountZero: "暂无评论",
    commentCountSuffix: "条评论",
    uncategorizedLabel: "未分类",
    prevPage: "← 上一页",
    nextPage: "下一页 →",
    paginationAriaLabel: "文章列表分页",
    emptyFeed: "暂无公开文章。",
    emptyCategory: "此分类下暂无公开文章。",
    emptyArchive: "该月份暂无可公开归档的文章。",
    emptySearch: "未找到与关键词匹配的文章，请尝试其他字词。",
    backToPastHome: "返回旧站首页",
  }),
  post: Object.freeze({
    breadcrumbHome: "首页",
    postedOn: "发表于",
    postedBy: "作者",
    postedIn: "分类",
    chaptersHeading: "章节目录",
    chapterPrefix: "当前章节：",
    pdfNoticeTitle: "本文为 PDF 排版稿件",
    pdfNoticeBody:
      "2021 旧站版面仅支持纯文字与插图流，如需完整浏览 PDF 跨页版面，请前往现网阅读页。",
    openInNewSite: "在新站阅读完整版 →",
    prevPostLabel: "上一篇",
    nextPostLabel: "下一篇",
    commentsHeading: "评论",
    commentsCountSuffix: "条回应",
    commentsEmpty: "目前尚无评论。",
    readOnlyCommentNotice:
      "旧站时间胶囊为只读复古镜像，不开放发评或登录；如需留言与互动，请前往新站原作页：",
    readOnlyCommentLink: "在新站查看与评论",
    replyPrefix: "回复",
  }),
  taxonomy: Object.freeze({
    friendshipLabel: "友谊赛",
    originalsBucketLabel: "原稿",
    draftsBucketLabel: "活动稿",
    uncategorizedLabel: "未分类",
    uncategorizedDescription: "未归属于特定正赛或活动的公开作品与展厅独立稿件。",
  }),
  states: Object.freeze({
    loadingText: "正在调阅旧站档卷……",
    notFoundTitle: "未找到页面（404）",
    notFoundBody:
      "你访问的旧站页面不存在，或对应作品目前未公开发布。你可以返回旧站首页，或通过右上角时间机器穿越回新站。",
    errorTitle: "旧站档卷暂时无法读取",
    errorBody: "调阅数据时发生临时故障，请稍后重试，或点击「穿越未来」返回破晓新站。",
    retryAction: "重新加载",
  }),
  privacyPolicy: Object.freeze({
    title: "隐私政策",
    archiveBanner:
      "此页复刻自 2021-09-14 旧站（paulshaw.scusfa.com）历史存档，仅作纪念展示；现行站点规则以新站《破晓章程》为准。",
    sections: Object.freeze([
      Object.freeze({
        heading: "我们是谁",
        paragraphs: Object.freeze([
          "这里是四川大学科幻协会破晓写作组的历史旧站镜像，原站点地址为 paulshaw.scusfa.com（2021 年存档）。",
        ]),
      }),
      Object.freeze({
        heading: "关于本旧站时间胶囊",
        paragraphs: Object.freeze([
          "旧站时间胶囊仅以只读方式展示破晓现网数据库的公开作品、历届分类与公开评论，不在此处收集任何新的表单提交、注册信息或评论数据。",
          "盲审期未揭面的参赛稿件在旧站同样严格隐藏真实笔名与精确投稿时间；草稿、仅社员可见作品及已下架内容均不会在旧站呈现。",
        ]),
      }),
      Object.freeze({
        heading: "历史原站留痕（2021）",
        paragraphs: Object.freeze([
          "原 WordPress 5.8.1 站点曾用于收录第四届“破晓”征文（预赛、第一轮、第二轮、决赛、外场与友谊赛）、2021 冬季活动、2021 夏日活动、人月计划及中秋特辑等作品与读者留言。",
          "如今通过「时间机器」功能，此后新增的历届正赛、常规活动与独立公开作品亦已按旧站当时的分级脉络实时归入对应目录。",
        ]),
      }),
    ]),
  }),
});
