# 打包审计台

登记打包审计剖面，记录构建前后各模块的引入链与最终体积分布。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

生产预览运行 `npm run preview`。首页可前往路线图册、产物取证与预算复核或分包方案实测。

- 路线图册可分别打开三段剖面并核对浏览器加载记录。
- 产物取证与预算复核可读取当前构建资源和页面请求记录。
- 分包方案实测可运行依赖路径、产物差异、双语交接、分段报告和制品摘要五种场景。运行记录包含实际浏览器传输字节和业务结果，可选择一笔记录按预算签发并下载回执。

## 路线图册：批量复跑与交接

`desk.html`（`desk.js` + `desk-batch/`）在原有“逐条按记录复跑”之外新增**批量复跑**：

- 先在“访问测量”里保存两条测量：第一条是含**北坡 + 山脊**高程详图的原记录；再用该记录行的“按此记录复跑”另存一条**只查看北坡图**的复跑。
- 点“批量复跑”打开**批量分配界面**，一次勾选两条测量并选择当班值班人；打开分配界面只读取 `localStorage` 中的保存记录，**不下载任何详图**。
- 开始后按保存先后组成批量组：北坡阶段由组内第一条实际发出 `north.png` 请求，第二条以“已受理、等待同一张图”挂到同一条传输上；同一页面会话内每张详图只创建一个 `Image`、只产生一次实际图片下载。
- 执行中可把组内第一条**从批量组撤下**：它已发出的北坡请求与响应作为真实传输永久留痕（回执可查首发方为被撤项/值班人甲），但撤项不会被任何其他传输补成成功。
- 另一位值班人可**领取**第一项的山脊；只领未发时撤项会把原领取置为“已撤回”，此后的发送动作被状态机拦截并记录，不产生山脊请求。
- 北坡响应返回后，仍有效的第二条可**从原领取接收**，或**明确交给已领取山脊的值班人继续**并由对方确认；两种路径都只产生一笔成功回执。
- 每份**复跑回执**（`bundle-audit-desk:batch-receipts-v1`）内嵌保存时原测量快照、采用的北坡传输（路径/序号/字节）、实际发出请求的值班人与复跑项、山脊领取撤回与拦截记录、完整时间线；刷新页面后仍可逐条回查。批量会话在 `bundle-audit-desk:batch-session-v1`，页面实测图片传输在 `bundle-audit-desk:image-transports-v1`。
- 页面暴露 `window.deskBatch`（`start / removeItem / claimRidge / sendRidge / receiveOriginal / offerHandover / confirmHandover / getReceipts / transportRows` 等）供自动化复核驱动，动作与界面按钮等价且同样落盘。

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 扫描记录 | `scan` | 扫描记录 | 扫描范围、入口文件、依赖深度 |
| 依赖图谱 | `graph` | 依赖图谱 | 根模块、直接依赖、传递依赖 |
| 补丁模块 | `polyfill` | 补丁模块 | 补丁名称、目标API、体积开销 |
| 转译记录 | `transpite` | 转译记录 | 源语法、目标语法、转换次数 |
| 压缩记录 | `minify` | 压缩记录 | 源文件、压缩算法、压缩比例 |
| 资源目录 | `assetdir` | 资源目录 | 目录路径、文件数量、总体积 |
| 类型文件 | `type_only` | 类型文件 | 声明路径、依赖声明、是否剥离 |
| 桶文件 | `barrel` | 桶文件 | 桶路径、重导出数、是否保留 |
| 外部依赖 | `external` | 外部依赖 | 包名、引入方式、打包结果 |
| 副作用模块 | `sidefx` | 副作用模块 | 模块路径、副作用类型、是否保留 |
| 二进制资源 | `binary` | 二进制资源 | 资源路径、原始体积、编码方式 |
| 环境变量 | `environment` | 环境变量 | 变量名、替换值、注入位置 |
| 产物体积 | `assetdir2` | 产物体积 | 产物路径、目标体积、是否通过 |
| 体积预算 | `size2` | 体积预算 | 预算项、设定上限、当前实际 |
| 审计报告 | `report3` | 审计报告 | 报告标题、审计范围、生成时刻 |
| 趋势分析 | `trend` | 趋势分析 | 分析对象、起始版本、终止版本 |
| 优化建议 | `advise` | 优化建议 | 建议对象、优化方向、预估收益 |
| 体积告警 | `alarm` | 体积告警 | 告警项、告警阈值、当前数值 |

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `bundle-audit-desk:entries` 这一项，或调用 `resetModule(模块)`。
