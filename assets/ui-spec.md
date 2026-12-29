# 左西视觉工作台-UI设计规范

# 左西视觉工作台 · UI 设计规范与复刻手册

> 用途：把「左西视觉工作台」的界面视觉与交互体系完整复刻到另一个项目。
> 本文件所有颜色、尺寸、阴影、类名均直接提取自项目源码（`src/index.css`、`tailwind.config.js`、`SideBar.tsx`、`TopBar.tsx`、`WorkbenchDialog.tsx`、`PoseTransferTool.tsx`、`DropUploadBox.tsx`、`uploadTheme.ts`、`layoutTheme.ts`、`StickyParamsPanel.tsx`、`RecentTasks.tsx`、`ImageLightbox.tsx`）。
>
> 复刻方式二选一：
>
> 1. 人照着搭：按第 2～8 章逐项复制 token 与组件代码。
> 2. 交给 AI 复刻：直接把本文件全文发给 AI，附上文末「第 10 章 复刻提示词模板」。

---

## 1. 设计定位与风格关键词

- **一句话风格**：浅暖灰底 + 白色圆角卡片 + **暖金（黄铜金）主色** + 极细暖灰描边 + 轻投影 + 紧凑小字号信息面板；弹窗统一「暖米描边 + 金色图标徽标 + 浅米底脚栏」。
- **气质**：电商视觉工具 / 专业创作台，克制、干净、不花哨，金色只用在「主按钮、选中态、关键图标、徽标」，其余大面积留白。
- **辅助强调色**：品牌金负责「选中与行动」；蓝色（`#5B8FF5` / `#3B76E8`）只用于上传空态的「+」与文字链接、拖拽高亮。
- **技术栈**：React 18 + TypeScript + Vite + Tailwind CSS v3 + `tailwindcss-animate` + shadcn/ui（Button 等）+ Radix UI + `lucide-react` 图标 + `sonner` Toast。
- **图标规范**：统一 `lucide-react`，默认 `className="h-4 w-4"`、`strokeWidth={1.7}`（导航、卡片按钮）或 `1.8`；小按钮内图标 `h-3.5 w-3.5` / `h-3 w-3`。

---

## 2. 色彩体系（精确色值）

### 2.1 品牌金与暖米色系（复刻这套 UI 的核心）

| 角色 | 色值 | 使用场景 |
| --- | --- | --- |
| 品牌主金（按钮底 / 图标） | `#B98A3E` | 主按钮背景、选中导航图标、弹窗图标、主徽标 |
| 主金 hover | `#A6792F` | 金色主按钮悬停 |
| 深金文字（选中项文字） | `#6B5427` | 侧栏选中项文字 |
| 金棕文字（徽标 / 提示文字） | `#8A6B33` | 金色徽标文字、提示条文字、头像首字 |
| 浅金选中底 | `#F8F2E5` | 侧栏选中项背景 |
| 浅金徽标底 | `#FBF4E5` | 计数徽标、回填提示条背景 |
| 浅金图标徽标底 | `#F5EBD8` | 弹窗左上角图标方块背景 |
| 淡黄提示底 | `#FDF7E6` | 顶部提示条 `HINT_BAR` |
| 浅金头像底 | `#F3E7CF` | 顶栏圆形头像背景 |
| 浅金 hover 底 | `#FDFAF4` | 顶栏胶囊按钮 hover 背景 |
| 极浅米底（卡片内分区） | `#F7F6F1` | 上传分区、参数分区背景、结果图占位底 |
| 弹窗脚栏米底 | `#FCFBF8` | 弹窗 footer 背景 |
| 浅金边框（选中 / 徽标） | `#EAD9B8` / `#E7DCC4` / `#E8D9BC` | 选中菜单描边、金色徽标描边、胶囊按钮描边 |
| 选中卡片金边 | `#D8B77D` | 结果卡片选中态边框 |
| 金 focus 边框 | `#C79A4B` | 文本框 focus、拖拽框 hover、横幅上传 hover 边 |

### 2.2 中性色（页面骨架）

| 角色 | 色值 / 类名 | 说明 |
| --- | --- | --- |
| 工具页主背景 | `#FAFAF7` | 三栏工具页底色 |
| 全局背景 | `hsl(var(--background))` = `#F5F6F8` | shadcn `--background: 220 14% 96%` |
| 页面渐变底 | `bg-gradient-to-br from-background via-secondary/30 to-background` | 最外层包裹容器 |
| 卡片 / 侧栏 / 面板白底 | `#FFFFFF`（`bg-white` / `bg-card`） | 侧栏、顶栏、参数栏、卡片 |
| 面板内分区底 | `#F7F6F1` | `rounded-xl border border-[#EEEDE6] bg-[#F7F6F1] p-3` |
| 细描边（面板间分隔） | `#ECEBE4` | 参数栏右边框、结果卡边框、结果图外框 |
| 细描边（卡片内分区） | `#EEEDE6` | 内部分区卡片边框 |
| 细描边（输入框 / 次按钮） | `#E5E4DC` | 次按钮、textarea、小按钮边框 |
| 胶囊按钮描边 | `#E8E5DC` | 顶栏保存设置 / 主题开关 |
| 次按钮 hover 底 | `#F7F6F1` / `#F2F3F6` | 次按钮 hover |
| 正文文字 | `#1A1A1A`（`--foreground: 0 0% 10%`） | 标题、主要文字 |
| 次文字 | `#4A505A` | 次按钮文字 |
| 弱化文字 | `hsl(var(--muted-foreground))` ≈ `#64748B` | 辅助说明、时间、文件名；常用 `text-muted-foreground`、`text-foreground/70`、`text-muted-foreground/70` |

### 2.3 功能色

| 角色 | 色值 | 场景 |
| --- | --- | --- |
| 上传加号蓝 | `#5B8FF5` | 上传空态「+」 |
| 链接蓝 | `#3B76E8` | 「从历史记录导入」链接（hover 下划线） |
| 拖拽激活蓝 | `#5B8FF5` ring / `#F6F9FF` 底 / `#3B76E8` 35% ring / `#EEF4FE` 底 | 拖拽图片悬停时 |
| 危险主红（按钮） | `#C94F4F`，hover `#B24343` | 删除确认主按钮、卡片「删除」文字 |
| 危险浅底 | `#FBEAEA`（图标底）、`#FDF3F3`（hover 底）、`#E8C4C4`（hover 边） | 删除图标块、删除按钮 hover |
| 系统成功 / 警告 / 错误 | `--success:#16a34a`、`--warn:#f59e0b`、`--danger:#ef4444`；shadcn `--destructive: 0 75% 58%` | 状态点、表单校验、`text-destructive` |

### 2.4 shadcn HSL 基础变量（直接放进 `:root`）

```css
:root {
  --background: 220 14% 96%;      /* #F5F6F8 */
  --foreground: 0 0% 10%;         /* #1A1A1A */
  --card: 0 0% 100%;
  --card-foreground: 0 0% 10%;
  --popover: 0 0% 100%;
  --popover-foreground: 0 0% 10%;
  --primary: 210 90% 60%;         /* 注意：shadcn 的 primary 是蓝；品牌金按钮在组件里直接写 #B98A3E */
  --primary-foreground: 0 0% 100%;
  --secondary: 210 60% 94%;
  --secondary-foreground: 210 80% 20%;
  --muted: 210 20% 96%;
  --muted-foreground: 210 10% 45%;
  --accent: 210 90% 60%;
  --accent-foreground: 0 0% 100%;
  --destructive: 0 75% 58%;
  --destructive-foreground: 0 0% 100%;
  --border: 210 15% 90%;
  --input: 210 15% 88%;
  --ring: 210 90% 60%;
  --radius: 0.85rem;              /* 13.6px */
}

.dark {
  --background: 0 0% 8%;
  --foreground: 0 0% 96%;
  --card: 0 0% 12%;
  --card-foreground: 0 0% 96%;
  --popover: 0 0% 12%;
  --popover-foreground: 0 0% 96%;
  --primary: 210 90% 62%;
  --primary-foreground: 0 0% 100%;
  --secondary: 210 18% 18%;
  --secondary-foreground: 0 0% 96%;
  --muted: 210 12% 16%;
  --muted-foreground: 210 8% 68%;
  --accent: 210 90% 62%;
  --accent-foreground: 0 0% 100%;
  --destructive: 0 65% 55%;
  --destructive-foreground: 0 0% 100%;
  --border: 210 12% 22%;
  --input: 210 12% 22%;
  --ring: 210 90% 62%;
}
```

> **重要提醒（复刻最容易踩的坑）**：项目里存在「两套主色」：
>
> - `--primary` 是蓝色（历史 shadcn token），`Button` 默认 variant、`btn-primary` 类仍是蓝底；
> - **工作台业务界面实际用的是「暖金」**：所有主按钮、选中态、徽标都在组件里直接写 `#B98A3E` 这一套硬编码色值，或走 `WB_BTN_PRIMARY`。
> 所以复刻时请以 **2.1 品牌金色板 + **`WB_BTN_*`** 常量 + 组件代码** 为准，不要只改 `--primary`。

---

## 3. 字体与字号层级

### 3.1 字体引入（index.html）

```html
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Noto+Sans+SC:wght@300;400;500;700;900&family=Noto+Serif+SC:wght@500;600;700;900&display=swap" rel="stylesheet">
```

字体栈：

- 正文 / UI：`"Noto Sans SC", "PingFang SC", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`
- 品牌衬线（如需中文衬线标题）：`"Noto Serif SC", "Songti SC", "STSong", "SimSun", serif`
- 等宽（数字、任务号）：`font-mono` 或 `tabular-nums`（计时、计数必加 `tabular-nums`）

全局基础规则（`@layer base`）：

- `html { font-size: 17px; -webkit-font-smoothing: antialiased; }`（复刻新项目建议保持 16px，原因见下）
- `body { font-weight: 400; line-height: 1.65; }`
- `h1` 24px / 800，`h2` 20px / 700，`h3` 17px / 700，`h4` 15px / 600，标题 `letter-spacing: -0.01em ~ 0`
- `button, .btn { font-weight: 600 }`，`label { font-weight: 500 }`，下拉选项与触发器强制 `font-weight: 400`

### 3.2 面板实际字号（工作台内部大量用 px 任意值，必须照抄）

| 用途 | 字号 / 字重 | 类名示例 |
| --- | --- | --- |
| 参数面板分区标题 | 13px / 600 | `text-[13px] font-semibold text-foreground` |
| 参数面板输入标签 | 11px / 500 | `text-[11px] font-medium text-foreground/80` |
| 参数栏主按钮文字 | 13px / 600 | `text-[13px] font-semibold` |
| 弹窗标题 | 15px / 600 | `text-[15px] font-semibold leading-5` |
| 弹窗正文 / 按钮文字 | 12.5px / 400\~500 | `text-[12.5px] leading-relaxed` |
| 弹窗副标题 / 说明 | 11.5px / 400 | `text-[11.5px] text-muted-foreground` |
| 侧栏菜单项 | 13px / 400（选中 500） | `text-[13px]`，选中加 `font-medium` |
| 侧栏分组标题 | 11px / 500 / 55% 透明度 | `text-[11px] font-medium text-muted-foreground/55` |
| 顶栏胶囊文字 | 12px / 400 | `text-[12px] text-foreground/80` |
| 卡片状态徽标 / 时间 / 任务号 | 10.5px / 500 或 400，数字 `tabular-nums` | `text-[10.5px]` |
| 卡片底部操作按钮 | 11px / 500 | `text-[11px] font-medium` |
| 辅助说明 / 提示 | 10px～11px / 400 | `text-[10px] leading-snug text-muted-foreground` |

> 复刻建议：组件内统一使用 `text-[12.5px]`、`text-[11px]` 这类 px 值，不要用 `text-sm`/`text-base` 去对应面板文字——因为项目 `tailwind.config.js` 把 `fontSize` 重映射到了 CSS 变量（`--text-sm:16px`、`--text-base:17px`），直接用 `text-sm` 会偏大。

---

## 4. 圆角、间距、阴影、边框与动效

### 4.1 圆角

| 级别 | 值 | 用途 |
| --- | --- | --- |
| 小圆角 | `rounded-md`（11.6px 或固定 8px）/ `rounded-lg`（`--radius`=13.6px） | 按钮统一 `rounded-lg`，小按钮也是 `rounded-lg` |
| 控件圆角 | `rounded-xl`（12px） | 主生成按钮、分区卡片、上传方块、结果图外框、徽标图标块 |
| 卡片圆角 | `rounded-2xl`（16px） | 结果任务卡片、普通参数面板、卡片面板 `card-panel` |
| 弹窗圆角 | `rounded-[20px]` | `WorkbenchDialog` 固定 20px |
| 胶囊圆角 | `rounded-full`（9999px） | 顶栏胶囊按钮、头像、状态徽标、灯箱工具条 |

### 4.2 阴影与描边（来自 `index.css`）

```css
:root {
  --elev-flat: none;
  --elev-ring: 0 0 0 1px rgba(255,255,255,0.6) inset, 0 0 0 1px rgba(0,0,0,0.04);
  --elev-raised: 0 8px 32px rgba(20, 20, 20, 0.06), 0 1px 0 rgba(255,255,255,0.6) inset;
  --elev-sticky: 0 1px 0 rgba(0,0,0,0.04);
  --focus-ring: 0 0 0 3px rgba(253, 210, 58, 0.35);
}
```

常用固定阴影：

- 结果任务卡：`shadow-[0_1px_2px_rgba(15,23,42,0.04)]`（极轻）
- 上传空态方块：`shadow-[0_1px_3px_rgba(60,52,34,0.05)]` + `ring-1 ring-[#F0EDE4]`（用 ring 代替粗边框，视觉更轻）
- 弹窗：`shadow-[0_24px_70px_rgba(60,52,34,0.26)]`（暖棕调投影）
- **特殊边框规则**：`.border-border` / `.border-border/60` 在浅色下被 `index.css` 覆盖为白边 + 内高光 + 外投影：
  ```css
  .border-border, .border-border\/60, .border-border\/50 {
    border-color: rgba(255, 255, 255, 0.85) !important;
    box-shadow: 0 1px 0 rgba(255, 255, 255, 0.6) inset, 0 6px 24px rgba(20, 20, 20, 0.06);
  }
  ```

### 4.3 动效与滚动条

- 过渡统一 `transition-colors`（按钮/导航）或 `transition-all`（图标按钮缩放出现）
- 弹窗进入：`animate-in fade-in duration-150`（遮罩）+ `animate-in fade-in zoom-in-95 duration-150`（弹窗本体），依赖 `tailwindcss-animate`
- 大图灯箱进入：`animate-in fade-in duration-200`
- 加载态：`Loader2` 图标 + `animate-spin`（`h-3 w-3` 徽标内、`h-4 w-4` 按钮内、`h-4 w-4 opacity-60` 预览占位）
- 卡片悬停浮起（仅作品图片网格用 `.hover-lift`）：
  ```css
  .hover-lift { transition: transform 220ms cubic-bezier(0.22,1,0.36,1), box-shadow 220ms cubic-bezier(0.22,1,0.36,1); }
  .hover-lift:hover { transform: translateY(-4px); box-shadow: 0 16px 40px rgba(20,20,20,0.15), 0 2px 8px rgba(20,20,20,0.06), 0 1px 0 rgba(255,255,255,0.7) inset; }
  ```
- 自定义滚动条：
  ```css
  ::-webkit-scrollbar { width: 8px; height: 8px; }
  ::-webkit-scrollbar-thumb { background: rgba(0,0,0,0.12); border-radius: 8px; }
  ::-webkit-scrollbar-thumb:hover { background: rgba(0,0,0,0.22); }
  ::-webkit-scrollbar-track { background: transparent; }
  .dark ::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.14); }
  ```
- 弹窗遮罩毛玻璃：弹窗 `bg-[#2B2418]/45 backdrop-blur-[3px]`；侧栏移动遮罩 `bg-foreground/30 backdrop-blur-sm`；顶栏 `bg-card/90 backdrop-blur-md`。

---

## 5. 整体布局骨架（可直接复制）

### 5.1 尺寸常量

- 顶栏高度：`h-16`（64px），`sticky top-0 z-30`，`bg-card/90 backdrop-blur-md`，左右 `px-4 lg:px-6`
- 侧栏宽度：展开 `lg:w-[208px]`，收起 `lg:w-[72px]`；位置 `top-16`，高度 `h-[calc(100vh-4rem)]`，背景 `bg-card`，右边框 `border-r border-border/60`
- 侧栏收起状态持久化：localStorage 键 `workbench_sidebar_collapsed`（`"1"` 表示收起）
- 左参数栏宽度（所有工具页统一）：`PARAM_PANEL_WIDTH_CLASS = "w-[480px]"`
- 右「最近任务」竖栏宽度：`RECENT_TASKS_RAIL_WIDTH_CLASS = "w-[86px]"`
- 主内容区：`flex-1 min-w-0 px-4 py-5 lg:px-6 lg:py-6`，内部 `w-full space-y-5`

### 5.2 顶层骨架 JSX

```tsx
<div className="min-h-screen bg-gradient-to-br from-background via-secondary/30 to-background">
  <TopBar onToggleSidebar={() => setMobileOpen(v => !v)} />   {/* h-16 sticky */}
  <div className="flex">
    <SideBar activeKey={activeKey} onSelect={setActiveKey} mobileOpen={mobileOpen} onCloseMobile={() => setMobileOpen(false)} />
    <main className="flex-1 min-w-0 px-4 py-5 lg:px-6 lg:py-6" style={{ contain: "layout style" }}>
      <div className="w-full space-y-5">
        {/* 工具模块：切走只隐藏、不卸载，保留上传图 / 提示词 / 任务轮询 */}
        <div className={activeTool === "pose-transfer" ? "block" : "hidden"} aria-hidden={activeTool !== "pose-transfer"}>
          <PoseTransferTool />
        </div>
        <div className={activeTool === "freeform-gen" ? "block" : "hidden"} aria-hidden={activeTool !== "freeform-gen"}>
          <FreeformGenTool />
        </div>
      </div>
    </main>
  </div>
</div>
```

> **关键交互规则**：工具模块用 `block` / `hidden` 切换保留挂载（而不是条件渲染卸载），用户切去别的板块再回来，已上传的图片、提示词、正在生成的任务都不会丢。

### 5.3 侧栏 SideBar（真实类名，直接可用）

导航分组：「创作板块」（各 AI 工具）、「修图板块」（修图工具）、「我的资源」（历史记录 Library 图标 / 消耗记录 ReceiptText 图标）、「设置」（账号管理 UserRound 图标）。

```tsx
<aside className={cn(
  "fixed left-0 top-16 z-50 flex h-[calc(100vh-4rem)] w-[208px] flex-col border-r border-border/60 bg-card py-3 transition-[width,transform] lg:sticky lg:top-16 lg:z-10 lg:translate-x-0",
  collapsed ? "lg:w-[72px]" : "lg:w-[208px]",
  mobileOpen ? "translate-x-0 shadow-2xl" : "-translate-x-full",
)}>
  {/* 顶部折叠图标按钮：只有一个图标 */}
  <button className="mx-2 mb-1 flex h-8 items-center justify-end rounded-lg px-2.5 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground">
    <PanelLeftClose className="h-4 w-4" />
  </button>

  <nav className="flex-1 space-y-5 overflow-y-auto px-2 py-1.5">
    {groups.map(group => (
      <div key={group.title} className="space-y-1">
        {!collapsed && (
          <div className="px-2.5 pb-1 pt-1 text-[11px] font-medium leading-4 text-muted-foreground/55">{group.title}</div>
        )}
        {group.items.map(item => (
          <button
            key={item.key}
            onClick={() => onSelect(item.key)}
            title={collapsed ? item.label : undefined}
            className={cn(
              "group relative flex w-full items-center gap-2 rounded-lg border border-transparent px-2.5 py-[7px] text-left text-[13px] font-normal transition-colors",
              collapsed && "lg:justify-center lg:px-0",
              isActive(item)
                ? "border-[#E7DCC4] bg-[#F8F2E5] font-medium text-[#6B5427]"
                : "text-foreground/70 hover:bg-muted/60 hover:text-foreground",
            )}
          >
            <item.Icon className={cn("h-4 w-4 shrink-0", isActive(item) ? "text-[#B98A3E]" : "text-foreground/60")} strokeWidth={1.7} />
            {!collapsed && <span className="truncate">{item.label}</span>}
          </button>
        ))}
      </div>
    ))}
  </nav>

  {!collapsed && (
    <div className="border-t border-border/60 px-4 py-2.5">
      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground/70">
        <LayoutGrid className="h-3 w-3" /><span>左西视觉工作台</span>
      </div>
    </div>
  )}
</aside>
```

### 5.4 顶栏 TopBar 右侧胶囊组（保存设置 / 深浅色开关 / 头像）

```tsx
<div className="flex items-center gap-2">
  {/* 胶囊按钮模板：边框 #E8E5DC，hover 金边 #E8D9BC + 米白底 #FDFAF4 */}
  <button className="flex h-8 items-center gap-1.5 rounded-full border border-[#E8E5DC] bg-white px-2.5 text-[12px] text-foreground/80 transition-colors hover:border-[#E8D9BC] hover:bg-[#FDFAF4]">
    <Download className="h-3.5 w-3.5 text-[#B98A3E]" />
    <span className="hidden sm:block">保存设置</span>
  </button>

  {/* 主题开关胶囊：h-8 px-2，内含 28×16px 小拨杆 */}
  <button className="flex h-8 items-center gap-1.5 rounded-full border border-[#E8E5DC] bg-white px-2 transition-colors hover:border-[#E8D9BC] hover:bg-[#FDFAF4]">
    <Sun className="h-3.5 w-3.5 text-[#B98A3E]" />
    <span className="hidden text-[12px] text-foreground/80 sm:block">浅色模式</span>
    <span className={cn("relative h-4 w-7 rounded-full transition-colors", dark ? "bg-[#B98A3E]" : "bg-[#E3E7EE]")}>
      <span className={cn("absolute top-[2px] h-3 w-3 rounded-full bg-white shadow-sm transition-all", dark ? "left-[14px]" : "left-[2px]")} />
    </span>
  </button>

  {/* 账号胶囊 */}
  <button className="flex items-center gap-2 rounded-full border border-[#E8E5DC] bg-white py-1 pl-1 pr-3 transition-colors hover:border-[#E8D9BC] hover:bg-[#FDFAF4]">
    <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[#F3E7CF] text-[12px] font-semibold text-[#8A6B33] ring-1 ring-[#E8D9BC]">左</span>
    <span className="hidden text-[12px] text-foreground/80 sm:block">用户名</span>
  </button>
</div>
```

### 5.5 工具页「三栏布局」骨架（左参数 480 + 中间结果自适应 + 右最近任务 86）

姿势迁移、自由换衣、换脸等页面统一采用这个骨架：

```tsx
<div className="!mt-0 flex h-[calc(100vh-108px)] flex-col overflow-hidden bg-[#FAFAF7] lg:h-[calc(100vh-116px)]">
  <div className="flex min-h-0 flex-1 items-stretch">

    {/* 左：参数栏 480px */}
    <div className="flex shrink-0 flex-col border-r border-[#ECEBE4] bg-white w-[480px]">
      <StickyParamsPanel className="!h-full min-h-0 rounded-none shadow-none" footer={<GenerateButton />}>
        <div className="space-y-4">
          {/* 分区卡片 */}
          <section className="rounded-xl border border-[#EEEDE6] bg-[#F7F6F1] p-3">
            <div className="mb-2 text-[13px] font-semibold text-foreground"><span className="text-destructive">*</span> 上传参考图</div>
            <div className="grid grid-cols-2 gap-3">{/* 2 个上传位 */}</div>
          </section>
        </div>
      </StickyParamsPanel>
    </div>

    {/* 中：结果区 */}
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between border-b border-[#ECEBE4] bg-white/70 px-4 py-2.5">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-foreground">生成结果</div>
        <button className="inline-flex items-center gap-1 rounded-lg border border-[#E5E4DC] bg-white px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground">
          <RefreshCw className="h-3 w-3" /> 刷新
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="space-y-4">{/* 结果任务卡片列表 */}</div>
      </div>
    </div>

    {/* 右：最近任务竖栏 86px */}
    <div className="shrink-0 border-l border-[#ECEBE4] bg-white w-[86px]">
      <div className="shrink-0 border-b border-[#ECEBE4] px-1 py-2 text-center text-[10px] font-medium text-muted-foreground">最近任务</div>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-2 py-2">{/* 56×56 缩略图 */}</div>
    </div>

  </div>
</div>
```

另一种「参数栏」形态（普通工具页使用）`StickyParamsPanel`：

- 外层：`flex h-[calc(100vh-8.5rem)] min-h-[480px] min-w-0 flex-col overflow-hidden rounded-2xl bg-card shadow-md`
- 顶部固定 header：`shrink-0 border-b border-border/50 px-6 pb-3 pt-5`
- 中间可滚动区：`min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-4`
- **底部固定生成条**（不随表单滚动）：`shrink-0 border-t border-border/60 bg-card/95 px-4 py-3 backdrop-blur-md`

---

## 6. 核心组件规范（含可直接复制的代码）

### 6.1 按钮体系（暖金版按钮常量）

以下 3 个常量来自 `WorkbenchDialog.tsx`，全站弹窗与表单按钮通用：

```ts
export const WB_BTN_PRIMARY =
  "inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-[#B98A3E] px-4 text-[12.5px] font-medium text-white transition-colors hover:bg-[#A6792F] disabled:cursor-not-allowed disabled:opacity-50"

export const WB_BTN_SECONDARY =
  "inline-flex h-9 items-center justify-center rounded-lg border border-[#E5E4DC] bg-white px-4 text-[12.5px] text-[#4A505A] transition-colors hover:bg-[#F7F6F1] disabled:cursor-not-allowed disabled:opacity-50 dark:border-border dark:bg-muted dark:text-foreground dark:hover:bg-muted/70"

export const WB_BTN_DANGER =
  "inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-[#C94F4F] px-4 text-[12.5px] font-medium text-white transition-colors hover:bg-[#B24343] disabled:cursor-not-allowed disabled:opacity-50"
```

补充按钮规格：

- **参数栏主生成按钮（吸底）**：`flex h-9 w-full items-center justify-center gap-1.5 rounded-xl bg-[#B98A3E] px-3 text-[13px] font-semibold text-white shadow-sm transition-colors hover:bg-[#A6792F] disabled:cursor-not-allowed disabled:opacity-60`，图标 `Wand2`（生成中换 `Loader2 animate-spin`）
- **卡片底部操作条按钮**（重新生成 / 重新编辑 / 删除）：
  - 普通：`inline-flex items-center gap-1.5 rounded-lg border border-[#E5E4DC] bg-white px-2.5 py-1.5 text-[11px] font-medium text-foreground/70 hover:bg-muted/50`
  - 删除：`... text-[#C94F4F] hover:border-[#E8C4C4] hover:bg-[#FDF3F3]`（去掉 `text-foreground/70 hover:bg-muted/50`）
- **危险文字按钮（取消任务）**：`inline-flex items-center gap-1 rounded-lg border border-destructive/30 bg-white px-2 py-1 text-[11px] font-medium text-destructive hover:bg-destructive/5`

### 6.2 统一弹窗 WorkbenchDialog（全站只用它，不用默认 shadcn 蓝黑弹窗）

视觉要点：20px 大圆角、暖米边框 `#E7E1D2`、暖棕深投影、左上 36×36 金色图标方块（危险态浅红底）、标题 15px/600、副标题 11.5px、底栏 `#FCFBF8` 米底右对齐按钮、遮罩 `bg-[#2B2418]/45 backdrop-blur-[3px]`、支持 Esc 关闭与点遮罩关闭、portal 到 `document.body`、默认 zIndex `10050`。

宽度档位：`sm: max-w-[380px]`、`md: max-w-[440px]`（默认）、`lg: max-w-[540px]`、`xl: max-w-[680px]`、`2xl: max-w-[900px]`。

完整结构（简化可直接复用版）：

```tsx
import { useEffect } from "react"
import { createPortal } from "react-dom"
import { X } from "lucide-react"
import { cn } from "@/lib/utils"

export function WorkbenchDialog({ open, onClose, title, subtitle, icon, children, footer, size = "md", tone = "gold" }) {
  useEffect(() => {
    if (!open) return
    const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); onClose?.() } }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [open, onClose])
  if (!open) return null

  const w = { sm: "max-w-[380px]", md: "max-w-[440px]", lg: "max-w-[540px]", xl: "max-w-[680px]", "2xl": "max-w-[900px]" }[size]

  return createPortal(
    <div className="fixed inset-0 z-[10050] flex items-center justify-center bg-[#2B2418]/45 p-4 backdrop-blur-[3px] animate-in fade-in duration-150"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.() }}>
      <div role="dialog" aria-modal="true" onMouseDown={(e) => e.stopPropagation()}
        className={cn("relative flex max-h-[86vh] w-full flex-col overflow-hidden rounded-[20px] border border-[#E7E1D2] bg-card text-foreground shadow-[0_24px_70px_rgba(60,52,34,0.26)] animate-in fade-in zoom-in-95 duration-150 dark:border-border", w)}>
        <div className="flex items-start gap-3 border-b border-[#F0EADF] px-5 py-4 dark:border-border">
          {icon && (
            <span className={cn("mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl",
              tone === "danger" ? "bg-[#FBEAEA] text-[#C94F4F]" : "bg-[#F5EBD8] text-[#B98A3E]")}>{icon}</span>
          )}
          <div className="min-w-0 flex-1 pt-0.5">
            <h2 className="truncate text-[15px] font-semibold leading-5 text-foreground">{title}</h2>
            {subtitle && <p className="mt-1 text-[11.5px] leading-relaxed text-muted-foreground">{subtitle}</p>}
          </div>
          {onClose && (
            <button onClick={onClose} aria-label="关闭" className="flex h-7 w-7 items-center justify-center rounded-full text-[#6B717C] hover:bg-[#F3EFE6] hover:text-foreground">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        {children != null && <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>}
        {footer != null && (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[#F0EADF] bg-[#FCFBF8] px-5 py-3.5 dark:border-border dark:bg-background/40">{footer}</div>
        )}
      </div>
    </div>,
    document.body,
  )
}
```

确认框规则：删除等破坏性操作 `tone="danger"`，图标 `Trash2`，确认按钮用 `WB_BTN_DANGER`；普通确认 `tone="gold"`，图标 `Info`，确认按钮 `WB_BTN_PRIMARY`，脚栏顺序 `[取消(WB_BTN_SECONDARY)] [确认]`。

### 6.3 上传组件规范

所有上传视觉统一来自 `uploadTheme.ts` 常量（直接复制）：

```ts
export const UPLOAD_EMPTY_BLOCK =
  "bg-white ring-1 ring-[#F0EDE4] shadow-[0_1px_3px_rgba(60,52,34,0.05)] hover:ring-[#DFDACC] hover:shadow-[0_2px_8px_rgba(60,52,34,0.08)]"
export const UPLOAD_DRAG_ACTIVE = "ring-2 ring-[#5B8FF5] bg-[#F6F9FF]"
export const UPLOAD_PLUS = "text-[#5B8FF5]"
export const UPLOAD_LINK = "text-[#3B76E8] hover:underline"
export const UPLOAD_CAPTION = "text-[11px] leading-tight text-muted-foreground"
export const UPLOAD_TILE =
  "flex h-[104px] w-[104px] shrink-0 items-center justify-center rounded-xl bg-white ring-1 ring-[#EDE9DF] shadow-[0_1px_3px_rgba(60,52,34,0.06)] transition-all hover:ring-[#DFDACC] hover:shadow-[0_2px_8px_rgba(60,52,34,0.10)]"
export const UPLOAD_BANNER =
  "flex min-h-[104px] w-full cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-[#DCD7C9] bg-white text-[13px] font-medium text-foreground transition-colors hover:border-[#C79A4B] hover:bg-[#FDFBF6]"
export const HINT_BAR =
  "flex items-start gap-2 rounded-lg bg-[#FDF7E6] px-3 py-2 text-[12px] leading-relaxed text-[#8A7A45]"
```

**单图上传（DropUploadBox）**：

- 外层壳（非 compact）：`w-full rounded-2xl bg-[#F6F5F0] p-2.5 sm:p-3`（浅米灰底托底）
- **空态**：正方形白方块 `flex aspect-square w-full cursor-pointer items-center justify-center rounded-xl` + `UPLOAD_EMPTY_BLOCK`（拖拽中换 `UPLOAD_DRAG_ACTIVE`），方块内**只放居中的蓝色「+」**（`Plus` 图标 `text-[#5B8FF5]`）。
  - 说明文字放在方块**外面**正下方居中：`UPLOAD_CAPTION`（默认「点击或拖拽上传图片」）
  - 再下一行蓝色链接：`mt-0.5 text-[11px] font-medium text-[#3B76E8] hover:underline`「从历史记录导入」
  - 点击弹「图片来源」选择弹窗（本地上传 / 历史成片），支持直接拖拽文件到方块
- **有图态**：正方形图框 `group relative aspect-square w-full overflow-hidden rounded-xl border border-border bg-card`，图片 `object-contain p-1 cursor-pointer`（点击重新上传）；左上角可选序号灰圆点 `h-5 w-5 rounded-full bg-[#8C8C8C] text-[11px] font-semibold text-white`；右上角悬浮 3 个小方钮（预览 ZoomIn / 画板编辑 Pencil / 删除 Trash2）：`flex h-8 w-8 items-center justify-center rounded-md bg-background/90 text-foreground shadow hover:bg-background`（删除钮 `text-destructive hover:bg-destructive hover:text-destructive-foreground`，compact 模式 `h-6 w-6`）。

**多图上传（MultiImageUploader）**：

- 缩略图尺寸：常规 `68×68 rounded-xl`、紧凑 `60×60 rounded-[14px]`、大图模式 `112×112 rounded-xl`，外框 `border border-border/60 shadow-sm`
- 缩略图左上角序号圆点、右上角 hover 浮现操作小圆钮（20×20 半透明黑底白图标），删除 hover 变红
- 追加空位：虚线小方块 `border border-dashed border-[#D5D0C2] bg-white/40 hover:border-[#C79A4B] rounded-[10px]`
- 整组拖拽悬停：`bg-[#EEF4FE] ring-2 ring-[#3B76E8]/35`

### 6.4 输入框 / 文本域 / Select

- **提示词 textarea**（直接可用类名）：
`w-full resize-y rounded-lg border border-[#E5E4DC] bg-white px-2.5 py-2 text-[12px] leading-relaxed text-foreground outline-none transition-colors placeholder:text-muted-foreground/70 focus:border-[#C79A4B]`
- 标签行：左侧 `text-[13px] font-semibold text-foreground`（必填加红色 `*`），右侧说明 `text-[10px] font-normal text-muted-foreground`（如「可选」）
- Select 下拉（CSS 变量）：`--select-bg:#ffffff; --select-fg:#3d3a34; --select-fg-active:#1f1c17; --select-hover:#f6f2e7; --select-mark:#b98a3e`（选中项右侧金棕圆点标记，文字不加粗）

### 6.5 状态徽标 / 提示条 / 错误框

- **运行中计数徽标**：`inline-flex items-center gap-1 rounded-full border border-[#EAD9B8] bg-[#FBF4E5] px-2 py-0.5 text-[10.5px] font-medium text-[#8A6B33]`，内置 `Loader2 h-3 w-3 animate-spin`，文字如「进行中 1/3」
- **普通计数徽标**：`rounded-full border border-[#E5E4DC] bg-[#F7F6F1] px-2 py-0.5 text-[10.5px] font-medium text-[#7A6A4A]`
- **回填 / 成功提示条**：`rounded-lg border border-[#EAD9B8] bg-[#FBF4E5] px-2.5 py-2 text-[11px] leading-snug text-[#8A6B33]`（示例文案：「已回填这条任务的参考图和提示词，点左侧「开始生成」即可重新生成」）
- **错误提示条**：`rounded-lg border border-destructive/30 bg-destructive/5 px-2.5 py-2 text-[11px] leading-snug text-destructive break-all`（表单级）或 `border-destructive/25`（卡片级）
- **顶部淡黄色提示条**：直接用 `HINT_BAR` 常量（淡黄底、无左侧竖线、可配圆形 i 图标）

### 6.6 结果任务卡片（历史记录大卡）

结构顺序（`rounded-2xl border bg-white p-4`，选中 `border-[#D8B77D]`、未选 `border-[#ECEBE4]`，`shadow-[0_1px_2px_rgba(15,23,42,0.04)]`）：

1. **头部行**：状态胶囊（进行中转圈 / 已完成绿 / 失败红 / 已取消灰）+ 创建时间 `text-[10.5px] tabular-nums text-muted-foreground` + 计时（Clock 图标 `h-3 w-3` + 用时）+ RunningHub 任务号（`text-[10px] text-muted-foreground/70` 截断）+ 右侧操作（运行中显示「取消任务」，完成后显示「保存成片」）
2. **副信息行**：`text-[11px] text-muted-foreground`（阶段文案、用时、提示词 `line-clamp-1`）
3. **输入小图行**：40～44px 正方形小缩略图（`h-11 w-11 rounded-lg border border-[#ECEBE4] object-cover cursor-zoom-in`），旁边显示输入文件名 `text-[10.5px] text-muted-foreground`
4. **输出图区**：`grid grid-cols-2 gap-3`，两列分别是「预览图」「最终图」：
   - 标题行 `mb-1.5 flex items-center justify-between text-[11px] font-medium text-foreground/80`，右侧「下载 / 保存」小链接 `text-[10.5px] text-muted-foreground hover:text-foreground`
   - 图框：`relative flex aspect-[3/4] items-center justify-center overflow-hidden rounded-xl border border-[#ECEBE4] bg-[#F7F6F1]`（3:4 比例，米色占位底）
   - 未出图占位：居中转圈 +「预览图生成中…」/`生成中` 文案（`text-[11px] text-muted-foreground`）；有图后 `h-full w-full cursor-zoom-in object-contain`
5. **底部操作条**（运行中不显示，只显示取消）：`mt-3 flex flex-wrap items-center gap-2 border-t border-[#F1F0EA] pt-2.5`，三个按钮依次是：
   - 重新生成（图标 `RotateCcw h-3.5 w-3.5`）
   - 重新编辑（图标 `Pencil h-3.5 w-3.5`）
   - 删除（图标 `Trash2 h-3.5 w-3.5`，红色文字）

**「重新生成 / 重新编辑 / 删除」的交互契约（与其他模块保持一致）**：

- **重新编辑**：把该任务当时的输入图（从服务端取回）与提示词回填到左侧上传位和输入框，顶部弹出金色提示条，不自动提交。
- **重新生成**：与重新编辑同样回填输入，由用户确认后手动点「开始生成」（不背着用户扣费）。
- **删除**：弹出 `WorkbenchConfirmDialog`（`tone="danger"`，标题「删除这条任务？」类）确认后删除。

### 6.7 右侧「最近任务」竖栏（86px 宽）

- 缩略图方块：`group relative h-14 w-14`（56×56px），圆角 `rounded-xl`（或 `rounded-lg`），选中加金环 `ring-2 ring-[#B98A3E]`（未选 `ring-1 ring-[#ECEBE4]`）
- 状态覆盖层（叠在缩略图上，`absolute inset-0 flex flex-col items-center justify-center gap-0.5 bg-background/55 backdrop-blur-[1px]`）：
  - 生成中：`Loader2 h-3 w-3 animate-spin` + 「生成中」`text-[9px] font-medium text-primary`（或金棕）
  - 排队中：`Clock` + 「排队中」
  - 失败：`bg-destructive/5 text-destructive/80` + `AlertCircle` + 「失败」
- 右下角多图角标：`absolute bottom-0.5 right-0.5 rounded bg-foreground/75 px-1 text-[9px] font-semibold text-background`
- 右上角删除圆钮（默认隐藏，hover 显示）：`absolute right-0.5 top-0.5 flex h-4 w-4 scale-0 items-center justify-center rounded-full bg-foreground/80 text-background transition-transform group-hover:scale-100 hover:bg-destructive`
- 顶部「回到最新」小按钮（有新任务时出现）与「继续创建」虚线方块 `h-14 w-14 rounded-lg border border-dashed border-border/70`（Plus 图标 + 10px 文字）

### 6.8 大图预览灯箱 ImageLightbox

- 遮罩：`fixed inset-0 z-[9999] flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm animate-in fade-in duration-200`
- 顶部右侧圆形半透明按钮（40×40，`rounded-full bg-background/10 text-background hover:bg-background/20`）：关闭（`right-4`）、下载（`right-16`）、复制（`right-28`）
- 顶部居中缩放工具条（胶囊）：`left-1/2 top-4 -translate-x-1/2 flex items-center gap-1 rounded-full bg-background/10 p-1 text-background backdrop-blur`（Minus / 百分比 `tabular-nums` 点击复位 / Plus / RotateCcw 旋转）
- 左右切换按钮：44×44 圆形半透明，垂直居中 `top-1/2 -translate-y-1/2`，`left-4` / `right-4`
- 图片：`max-h-[82vh] max-w-full select-none rounded-xl object-contain shadow-2xl`；底部居中半透明胶囊显示序号 `1 / 4` 或提示文字

### 6.9 Toast 通知

使用 `sonner`：`<Toaster position="top-center" richColors closeButton />`（顶部居中、带彩色状态、可关闭）。

---

## 7. 深色模式（Dark Mode）复刻方案

工作台深色模式有「两层」：

1. shadcn 语义类（`bg-card`、`text-foreground`、`border-border`）走 `.dark` 变量（见 2.4）；
2. 业务组件里大量写死的浅色 hex（`bg-white`、`bg-[#F7F6F1]`、`text-[#6B5427]`、`border-[#E5E4DC]`）通过 `index.css` 底部的 `.dark [class~="..."]`** 精确类名映射表**统一转成深色值。

**核心映射规则（照抄即可让深色不「外黑内白」）**：

```css
/* 白 / 米白卡片 → #1b1b1e */
.dark [class~="bg-white"], .dark [class~="bg-[#FAFAF7]"], .dark [class~="bg-[#F8F2E5]"],
.dark [class~="bg-[#FBF4E5]"], .dark [class~="bg-[#F7F6F1]"], .dark [class~="bg-[#FDFAF4]"] { background-color: #1b1b1e !important; }

/* 浅灰次级底 → #242428 */
.dark [class~="bg-[#F5F6F8]"], .dark [class~="bg-[#F2F3F5]"] { background-color: #242428 !important; }

/* hover 浅底 → #2b2b30 */
.dark [class~="hover:bg-muted/60"]:hover { background-color: #2b2b30 !important; }

/* 金色文字 → 提亮金 #dcb26b；hover 金 → #e8c584 */
.dark [class~="text-[#6B5427]"], .dark [class~="text-[#8A6B33]"], .dark [class~="text-[#B98A3E]"] { color: #dcb26b !important; }

/* 蓝色文字 → 提亮蓝 #7ea9f5 */
.dark [class~="text-[#3B76E8]"] { color: #7ea9f5 !important; }

/* 普通浅边框 → #34343a */
.dark [class~="border-[#E5E4DC]"], .dark [class~="border-[#ECEBE4]"], .dark [class~="border-[#EEEDE6]"] { border-color: #34343a !important; }

/* 暖金边框 → 暗金 #5c4e33 */
.dark [class~="border-[#E7DCC4]"], .dark [class~="border-[#E8D9BC]"] { border-color: #5c4e33 !important; }

/* 输入框 focus 金边 → #8a6f33 */
.dark [class~="focus:border-[#C79A4B]"]:focus { border-color: #8a6f33 !important; }
```

深色切换机制：`lib/appearance.ts` 的 `setAppearance("light" | "dark")` 给 `document.documentElement` 切换 `.dark` class（并设置 `data-appearance`），切换后派发 `window` 事件 `workbench-appearance-changed`，顶栏 `ThemeToggle` 监听该事件同步拨杆 UI。

---

## 8. 交互与设计纪律（复刻时别漏）

1. **不弹浏览器原生框**：所有确认、提示、图片来源选择、删除确认都走 `WorkbenchDialog` / `WorkbenchConfirmDialog`，保持暖金视觉统一。
2. **不自动扣费**：「重新生成」「重新编辑」只负责回填参数，必须用户手动点「开始生成」才真正提交。
3. **保留挂载**：切换左侧导航用 `block`/`hidden` 隐藏非当前工具，不销毁组件状态。
4. **状态可见**：生成中按钮 `disabled` + `Loader2 animate-spin`；预览区未出图时显示转圈 +「预览图生成中…」；并发计数徽标显示「进行中 x/3」。
5. **错误友好**：后端 / 网络原始报错（如 `Failed to fetch`）转成中文短提示（如「提交失败，请稍后再试」），不要把英文堆栈直接展示在主界面。
6. **金色克制原则**：金色用于主按钮、当前选中项、关键图标、提示条；普通文字与次要按钮保持灰黑白，避免满屏金色。
7. **服务端重启纪律**（针对带本地 worker 的复刻）：重启后台任务服务前先检查是否有运行中的任务，避免把用户的在跑任务打断成「已中断」。

---

## 9. Tailwind 配置（复刻直接可用）

```js
import animate from "tailwindcss-animate"

/** @type {import('tailwindcss').Config} */
export default {
  darkMode: ["class"],
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Noto Sans SC"', '"PingFang SC"', '"Microsoft YaHei"', "-apple-system", "BlinkMacSystemFont", '"Segoe UI"', "system-ui", "sans-serif"],
        brand: ['"Noto Serif SC"', '"Songti SC"', '"STSong"', '"SimSun"', "serif"],
        mono: ['"SF Mono"', "ui-monospace", "Menlo", "Consolas", "monospace"],
      },
      colors: {
        border: "hsl(var(--border))", input: "hsl(var(--input))", ring: "hsl(var(--ring))",
        background: "hsl(var(--background))", foreground: "hsl(var(--foreground))",
        primary: { DEFAULT: "hsl(var(--primary))", foreground: "hsl(var(--primary-foreground))" },
        secondary: { DEFAULT: "hsl(var(--secondary))", foreground: "hsl(var(--secondary-foreground))" },
        destructive: { DEFAULT: "hsl(var(--destructive))", foreground: "hsl(var(--destructive-foreground))" },
        muted: { DEFAULT: "hsl(var(--muted))", foreground: "hsl(var(--muted-foreground))" },
        accent: { DEFAULT: "hsl(var(--accent))", foreground: "hsl(var(--accent-foreground))" },
        popover: { DEFAULT: "hsl(var(--popover))", foreground: "hsl(var(--popover-foreground))" },
        card: { DEFAULT: "hsl(var(--card))", foreground: "hsl(var(--card-foreground))" },
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },
    },
  },
  plugins: [animate],
}
```

> 依赖安装参考：`npm i tailwindcss-animate lucide-react class-variance-authority clsx tailwind-merge @radix-ui/react-slot sonner`（弹窗若不需要 Radix Dialog 可以不用装，项目自定义 `WorkbenchDialog` 只用 `react-dom` portal）。

---

## 10. 给 AI 的一键复刻提示词模板

把上面整份文档连同下面这段一起发给 AI 即可：

```text
请严格按照附件《左西视觉工作台 · UI 设计规范与复刻手册》复刻一个相同视觉与交互风格的前端界面。

硬性要求：
1. 技术栈用 React + TypeScript + Tailwind CSS v3 + tailwindcss-animate + lucide-react（图标 strokeWidth 1.7～1.8）。配色不要用默认蓝色 primary 做主按钮，品牌主色统一用暖金 #B98A3E（hover #A6792F）。
2. 先落地设计 token：把文档第 2 章的 shadcn HSL 变量与品牌金色板写进 src/index.css 的 :root 与 .dark，加上自定义滚动条、--elev-* 阴影变量与 .dark 下写死浅色类的映射规则；tailwind.config.js 按第 9 章配置。
3. 布局骨架完全照第 5 章：h-16 毛玻璃顶栏（胶囊按钮 + 金色头像）、208px 可折叠为 72px 的侧栏（分组 11px 灰标题、选中项 #F8F2E5 底 + #E7DCC4 边 + #6B5427 字 + #B98A3E 图标）、主区三栏工具页（左 480px 参数栏 + 中间结果列表 + 右 86px 最近任务竖栏）。
4. 组件直接复用文档里的类名与代码：WB_BTN_PRIMARY / WB_BTN_SECONDARY / WB_BTN_DANGER、WorkbenchDialog（20px 圆角、金色图标方块、#FCFBF8 脚栏）、DropUploadBox（白底蓝加号方块 + 外部说明 + 「从历史记录导入」蓝链接）、StickyParamsPanel（底部生成按钮吸底）、结果任务卡（3:4 双图位 + 底部「重新生成 / 重新编辑 / 删除」）、最近任务 56×56 缩略图、ImageLightbox 大图灯箱。
5. 字号按文档 3.2 的 px 值（面板内 11～13px 紧凑字号），不要默认用 text-sm=16px。
6. 交互遵守第 8 章：统一弹窗、切模块保留组件状态、重新生成/重新编辑只回填不自动提交、生成中有转圈与禁用态、支持深浅色切换且不出现「外黑内白」。
7. 业务模块与数据先用占位 mock（至少 3 个工具入口、若干条不同状态的结果卡片），重点保证 UI 视觉与交互骨架 1:1 还原。完成后运行构建检查无报错，并给出预览。
```
