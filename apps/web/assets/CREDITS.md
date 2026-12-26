# PowlShaw V6.0 Open-Source Fonts, Brand Seal & Tokyo Tower Visual Assets Ledger (`CREDITS.md`)

> 契约依据：`docs/superpowers/specs/v6/02-design-system.md`（开源自托管字体、5 档红调完整倒悬东京塔视觉资产管线与品牌标识规范）。
> 红线承诺：全站字体 100% 采用 SIL Open Font License 1.1 开源授权；全站品牌印章与 5 档同源红系完整倒悬东京塔（`TOWER_TONE_KEYS`：`vermilion / lacquer / mist / amber / crimson`）均为破晓写作组原创自有资产；原 16 枚公版博物/天文铜版题饰已随 V6.0 视觉收束全量退役清理；仓库内严禁且不存在任何 AI 生成图像。

---

## 一、品牌印章与纸纤维瓦片资产（`AST-01`、`AST-02`、`AST-24`）

| 资产编号 | 文件路径                                                                                | 说明与生成方式                                                                                                                                                                                                                                                            | 授权状态                               |
| -------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `AST-01` | `apps/web/assets/brand/brand-mark.svg`、`apps/web/public/brand-mark.svg`                | 破晓写作组原创「方案 F1+ · 朔望同圆」矢量品牌徽记（基准假想圆 `R=370`、静止展翼飞鸟 `scale=0.89` 与默认 `E3` 破月残月 `R=370`，32u/56u 刀刻遮罩镂空封死翼缝碎红；站内 `<BrandMark />` 默认常驻残月，光端悬停或聚焦时纯 CSS 蚀影转为 F1+ 舒展日轮 `R=286`，离开回到残月）  | 破晓写作组原创自有品牌资产             |
| `AST-02` | `apps/web/public/{favicon.svg,favicon.ico,apple-touch-icon.png}`                        | 常驻 `E3` 残月昼夜自适应 Micro `favicon.svg`（浅/深色标签栏均呈残月并切换 `#1B1A18/#9E262B` 与 `#EBE6DD/#C4545A` 绛绯晚霞，42u/58u 粗镂空）、`16/32/48` 多尺寸 `favicon.ico` 及预留 `10%`（`18px`）`#F9F8F5` 宣白素纸安全边的 `180×180` 残月触控图标                      | 破晓写作组原创自有品牌资产             |
| `AST-03` | `apps/web/assets/tower/tower-v6-3d-{day,night}-4x.png`、`apps/web/public/plates/tower/` | 破晓倒悬东京塔 4× 原生无损透明 3D 渲染母版（昼/夜 `3632×3880`）、`/home` 首页三档主图 WebP，以及由 `scripts/build-tower-plates.mjs` 离线预烘焙的 5 档同源红系完整轮廓锐化 WebP（`vermilion / lacquer / mist / amber / crimson`，各含 `1x/2x/3x` 昼/夜双版，零裁切零模糊） | 破晓写作组原创自有视觉资产             |
| `AST-24` | `apps/web/public/textures/washi-grain.*.avif`                                           | 由 `@powlshaw/asset-pipeline`（`buildPaperGrain`）确定性周期噪声算法生成的 `256×256` 无缝灰度纸纤维瓦片（`≤ 6 KB`，零实时 `feTurbulence`）                                                                                                                                | 程序化数学生成（CC0 等效自有代码产物） |

---

## 二、八款自托管开源字体与 `PS-CJK-Punct` 标点归位子集（`02 §R3` · `v0.2.9` 扩展）

| 字体角色                                                                                      | 字体家族名                                                  | 源文件路径（`apps/web/assets/fonts-source/`）                   | 上游开源仓库与版权声明                                                                                                        | 开源协议                  |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| 刊头与作品主标题（`--font-display-serif`）及 `PS-CJK-Punct-Display` / `og-display-subset.ttf` | `GenRyuMin`（源流明体 400 / 500）                           | `GenRyuMin-Regular.ttf`、`GenRyuMin-Medium.ttf`                 | But Ko (`https://github.com/ButTaiwan/genryu-font`, v2.100, derived from Adobe Source Han Serif)                              | SIL Open Font License 1.1 |
| 正文衬线（`--font-body-serif`）及 `PS-CJK-Punct-Body`（400 / 600 双字重）                     | `Source Han Serif SC`（思源宋体 / Noto Serif SC 400 / 600） | `SourceHanSerifSC-Regular.ttf`、`SourceHanSerifSC-SemiBold.ttf` | Adobe / Google (`https://github.com/notofonts/noto-cjk` / `https://github.com/google/fonts/tree/main/ofl/notoserifsc`)        | SIL Open Font License 1.1 |
| 导语、引文与旁注便笺（`--font-marginalia`）及 `PS-CJK-Punct-Fangsong`                         | `Zhuque Fangsong`（朱雀仿宋 v0.212 400）                    | `ZhuqueFangsong-Regular.ttf`                                    | TrionesType (`https://github.com/TrionesType/zhuque`, 民国百宋仿宋活字复刻)                                                   | SIL Open Font License 1.1 |
| 按需懒加载阅读字体 · 温润楷体（`data-reading-font="wenkai"`）                                 | `LXGW WenKai`（霞鹜文楷 Lite v1.530 400）                   | `LXGWWenKai-Regular.ttf`                                        | LXGW (`https://github.com/lxgw/LxgwWenKai-Lite`, v1.530, derived from Fontworks Klee One)                                     | SIL Open Font License 1.1 |
| 按需懒加载阅读字体 · 现代无衬线（`data-reading-font="sans"`，400 / 600 双字重）               | `Source Han Sans SC`（思源黑体 / Noto Sans SC 400 / 600）   | `SourceHanSansSC-Regular.ttf`、`SourceHanSansSC-SemiBold.ttf`   | Adobe / Google (`https://github.com/notofonts/noto-cjk`, Noto Sans SC static instances at wght 400/600)                       | SIL Open Font License 1.1 |
| 按需懒加载阅读字体 · 圆润无衬线（`data-reading-font="rounded"`）                              | `Resource Han Rounded CN`（资源圆体 CN v0.990 400）         | `ResourceHanRoundedCN-Regular.ttf`                              | CyanoHao (`https://github.com/CyanoHao/Resource-Han-Rounded`, v0.990, derived from Adobe Source Han Sans)                     | SIL Open Font License 1.1 |
| 西文衬线、刊期大数字与旁注外文斜体                                                            | `Newsreader`（可变正体与可变斜体 300–600）                  | `Newsreader-Variable.ttf`、`Newsreader-Italic-Variable.ttf`     | Production Type (`https://github.com/productiontype/Newsreader` / `https://github.com/google/fonts/tree/main/ofl/newsreader`) | SIL Open Font License 1.1 |
| 等宽序号、时间戳与矩阵坐标（`--font-mono`）                                                   | `JetBrains Mono`（可变等宽 400–600）                        | `JetBrainsMono-Variable.ttf`                                    | JetBrains s.r.o. (`https://github.com/JetBrains/JetBrainsMono`)                                                               | SIL Open Font License 1.1 |

> 注：中文标点归位子集 `PS-CJK-Punct-*` 由 `scripts/build-fonts.mjs` 从具备完整 `GSUB` 双破折号合字（`U+2014 U+2014 → U+2E3A`）及 `GPOS` `halt` / `vhal` / `chws` / `kern` 表的 SIL OFL 字体源按 `02 §R3.1` 抽取并校验（其中 `Zhuque Fangsong`、`LXGW WenKai`、`Source Han Sans SC`、`Resource Han Rounded CN` 按统一标点委托机制复用完整标点表，确保零降级）。新增三款阅读字体仅在用户切换时按 `unicode-range` 懒加载，首屏预加载严格锁定 3 枚。

---

## 三、门廊隐藏音轨静态资产（`D20`、`09 §2.1`）

| 资产编号     | 文件路径                                               | 规格与处理方式                                                                                                                                                                                                                                      | 授权与版权说明                                                                                                     |
| ------------ | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `AST-AUD-01` | `apps/web/public/audio/prologue-bird.76dafa277f42.mp3` | 门廊扉页（`/`）角落隐藏背景音轨《白鸟过河滩（洛天依版）》，经 `ffmpeg` 转码为 `160kbps` CBR MP3（`44.1kHz` 立体声、`03:36`、`4,324,832 B`，保留原曲电平并抹除内嵌 ID3 标签）；前端锁死 `preload="none"` 与默认音量 `0.28`，仅点击羽毛后按需流式拉取 | 第三方音乐作品（原曲：ILEM），版权归原作者所有；仅作破晓站点门廊氛围背景音轨非商业展示，未经授权禁止提取或二次分发 |
