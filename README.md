# 物理题库 v4（physics-bank）

> 本地网站形态的题库与组卷系统：**v4 在 v3 的题库 / 组卷 / 导出引擎之上，新增多账号与角色权限（管理员 / 教师 / 学生）、个人空间、收藏、纠错、投稿审核、试卷发布、学生在线看卷、导出与审计**。
> **零 npm 依赖**（Node.js 原生 HTTP + 原生 ES Modules 前端）；数据保存在本机题库目录，服务默认只监听 `127.0.0.1`。

> 本仓库**只含程序代码**，不包含题库数据、不含任何 API Key / 密码 / 学生信息。题库数据请自备。
> v4 是 v3 代码原地演进，仍在同一仓库的 `v4` 分支发布（仓库名沿用 `physics-bank-v3`，正式版标签 `v4.0.x`）。

## v4 角色与功能

| 角色 | 能力 |
|---|---|
| **管理员 admin** | 题库维护与入库（PDF / 图片 / TeX / Word 识别入库、编辑、回收站）、精品卷管理、**用户管理**（建号 / 改角色 / 启用停用 / 重置密码）、**审核台**（投稿素材审核、纠错处理）、**系统管理**（概览、索引维护、审计日志）、外部模型配置；教师空间内节点可管理，但「教师试卷」系统组与各教师锁定根不可改名 / 删除 / 作为落点 |
| **教师 teacher** | 题库只读检索、组卷、加入试题栏；拥有**个人空间「我的试卷」**（精品卷内的锁定根，归入系统组「教师试卷」）；可从公共卷或他人可见卷复制到自己的空间；**发布试卷**（发给名下全部学生或指定学生，按卷覆盖答案策略）；导出 PDF / 工程 ZIP；**收藏题目 / 收藏试卷**、**纠错**、**投稿**（上传 PDF / 截图给管理员审核入库）；**我的学生**（学生列表与统一答案开关）。不能导入 / 编辑题目 |
| **学生 student** | 登录后首页即**我的试卷**（老师已发布且对自己可见的卷），在线查看试卷与题卡（是否显示答案由老师统一开关 × 按卷覆盖决定）；下载 PDF（**永远不含答案**）；收藏题目、提交纠错 |

**协作能力**
- **收藏**：题目收藏（复用 v3 题卡完整渲染）/ 试卷收藏（教师、管理员），只存 ID 引用，不复制题目或试卷。
- **纠错**：题卡「纠错」或独立页面提交，管理员在审核台处理；24 小时内同人同题限 5 条。
- **投稿**：教师上传 PDF / 图片素材（最多 10 个，单个 ≤ 20MB，合计 ≤ 60MB），管理员审核、标记已入库或驳回，可调用外部视觉模型识别进暂存批次。
- **发布**：发布快照冻结题号清单；学生端按发布人来路与名单过滤；答案策略三态（跟随统一开关 / 允许 / 禁止）。
- **审计**：登录、权限拒绝、用户管理、发布、收藏、纠错、投稿等关键动作落盘 `<stateDir>/audit/`，管理员可按人 / 动作 / 日期查询。

## 环境要求

| 依赖 | 版本 | 必需 | 用途 |
|---|---|---|---|
| Node.js | ≥ 18（建议 LTS 20/22） | 是 | 运行 `runtime/server.cjs`，零 npm 依赖 |
| 现代浏览器（Chrome / Edge / Safari） | — | 是 | 访问本地页面 |
| Python | ≥ 3.12（建议 3.13） | 否 | PDF 精确配图、判卷扫描、图片识别（`node scripts/deps-python.cjs` 自动装到 `deps/python`） |
| Ghostscript | 9.5+ | 否 | PDF 转图（未装时若有 Python / PyMuPDF 可替代大部分场景） |
| XeLaTeX（TeX Live / MiKTeX） | 含 `xelatex`、`dvisvgm` | 否 | 试卷导出 PDF、TikZ 图渲染 |

## 目录与数据布局

| 类型 | 默认位置（macOS） | 说明 |
|---|---|---|
| 程序目录 | 你克隆 / 解压的仓库目录（如 `~/WorkBuddy/physics-bank-v3`） | 代码与脚本；入口 `runtime/server.cjs` |
| 题库数据根 `dataRoot` | `~/Documents/物理题库/physics-bank` | 见下方结构；可在配置中改成任意路径 |
| 运行状态 `stateDir` | `<dataRoot>/.v4`（缺省） | 账号、会话、审计、收藏、纠错、导出产物、索引状态、日志、外部模型配置 |
| v4 配置文件 | `~/.physics-bank-v4/config.local.json`（推荐） | 权限 0600，已被 `.gitignore` 排除，**不要提交** |

**题库数据根（`dataRoot`）**
```
<dataRoot>/
├─ bank/                          # 题目：<题号>/q.tex、meta.yml、fig/*.png
├─ 工具箱/试卷/papers.json         # 精品卷与文件夹树（含发布信息 publish）
├─ _knowledge/                    # 知识点库 JSON
├─ _catalog/                      # 章节目录 JSON
├─ _drafts/ _staging/ _submissions/  # 草稿 / 暂存 / 投稿素材
└─ .v4/                           # 状态目录（stateDir，见下）
   ├─ accounts/                   # users.json、sessions.json、initial-admin-password.txt（首启一次）
   ├─ audit/                      # 按月审计日志
   ├─ personal/<uid>/             # 个人收藏（题目 favorites.json / 试卷 paper-favorites.json）
   ├─ corrections.json            # 纠错记录
   ├─ exports/                    # 导出作业与产物（24h TTL）
   ├─ dsh/physics-bank-v2/        # 外部模型配置 external-models.json（0600）
   ├─ index-state.json            # 索引状态
   └─ service.log / service.pid   # 服务日志与 PID
```

## 安装与配置（详细步骤）

### 1. 获取代码

```bash
git clone https://github.com/DaGua1991/physics-bank-v3.git physics-bank
cd physics-bank
git checkout v4          # 或指定正式版标签，如 v4.0.3
node -v                  # 需 ≥ 18
```

### 2. 准备题库数据目录

至少准备一个题库数据根（内含 `bank/`，可先建空目录，后续在管理员界面入库）：

```
<dataRoot>/
├─ bank/
├─ 工具箱/试卷/papers.json   # 可不存在，首次使用精品卷时由界面创建
├─ _knowledge/
└─ _catalog/
```

### 3. 写 v4 配置文件

创建 `~/.physics-bank-v4/config.local.json`（macOS / Linux 建议 `chmod 600`）：

```json
{
  "dataRoot": "/Users/你的名字/Documents/物理题库/physics-bank",
  "stateDir": "/Users/你的名字/Documents/物理题库/physics-bank/.v4",
  "host": "127.0.0.1",
  "port": 8799,
  "exportConcurrency": 2,
  "logLevel": "info"
}
```

- `dataRoot`：题库数据根（必填；v4 的题库根由该配置决定，不使用 v3 的 `settings.json` 向导）。
- `stateDir`：运行状态目录；省略时默认 `<dataRoot>/.v4`。
- `host` 默认 `127.0.0.1`，`port` 默认 `8799`；`exportConcurrency` 为导出并发（1–5，默认 2）。
- 可选工具链字段：`pythonBin`、`xelatexBin`、`gsBin`（不填则自动探测，等同于 `PB_PYTHON` / `PB_XELATEX` / `PB_GS`）。
- 配置文件查找顺序：环境变量 `PB_CONFIG` 指定的文件 → `<PB_DATA_ROOT>/.v4/config.local.json` → `~/.physics-bank-v4/config.local.json`。

### 4. 启动服务

**macOS（推荐）**：`scripts/service.sh` 检测到 `~/.physics-bank-v4/config.local.json` 会自动以 v4 模式启动：

```bash
./scripts/service.sh start
./scripts/service.sh health     # 期望 version: "4.0.x"
./scripts/service.sh status
./scripts/service.sh logs
./scripts/service.sh restart
# 开机自启（launchd，自动注入 PB_V4/PB_CONFIG）
./scripts/autostart.sh install
```

**Windows / Linux（手动指定 v4 环境变量）**：

```cmd
rem Windows cmd（先 cd 到程序目录）
set PB_V4=1
set PB_CONFIG=%USERPROFILE%\.physics-bank-v4\config.local.json
node scripts\service-cli.cjs restart
node scripts\service-cli.cjs status
```

```bash
# Linux / 通用
export PB_V4=1 PB_CONFIG="$HOME/.physics-bank-v4/config.local.json"
node scripts/service-cli.cjs restart
```

> 服务地址：`http://127.0.0.1:8799/physics-bank-v2/`；v4 健康检查：`http://127.0.0.1:8799/physics-bank-v4/health`。

### 5. 首次初始化管理员

1. 首次启动会在 `<stateDir>/accounts/initial-admin-password.txt` 生成一次性随机管理员口令（0600）。
2. 浏览器打开 `http://127.0.0.1:8799/physics-bank-v2/`，用户名 `admin`、填入该文件中的初始口令登录；系统会要求先修改密码（至少 10 位，含字母与数字）。改密成功后初始口令文件自动删除。
3. 忘记管理员密码时，在服务器本机重置：

```bash
node scripts/v4-admin-cli.mjs reset-password --username admin --password '新口令' --state-dir /path/to/.v4
# 也可 list / create-admin（详见脚本头注释）；重置后下次登录需再次改密
```

### 6. 配置用户与外部模型

- **用户管理**（管理员 → 左下角用户坞 →「用户管理」）：创建教师 / 学生账号，学生须绑定所属老师；支持改角色、启用停用、重置密码（重置后旧会话立即失效，下次登录强制改密）。
- **外部模型**（管理员 → 顶栏设置 →「外部模型」）：添加 OpenAI 兼容端点，填写名称、Base URL、模型名、API Key、用途（清洗 / 识图 / 识图+清洗），可测试连接。配置保存在 `<stateDir>/dsh/physics-bank-v2/external-models.json`（0600，不入库）；页面与接口只返回脱敏提示（如 `••••23de`）。
  - 从 v3 迁移：把旧机的 `~/.physics-bank-v3/dsh/physics-bank-v2/external-models.json` 复制到 `<stateDir>/dsh/physics-bank-v2/external-models.json`（0600）即可，无需重启。
- **可选工具链**：`node scripts/deps-python.cjs` 安装 Python 依赖到 `deps/python`；XeLaTeX / Ghostscript 按需安装；`node scripts/v4-doctor.mjs` 体检配置、数据目录、索引、工具链与端口。

### 7. 验证部署

```bash
curl -s http://127.0.0.1:8799/physics-bank-v4/health
# => {"ok":true,"version":"4.0.x","configLoaded":true,"dataRootWritable":true,"indexReady":true,"indexGramsReady":true}
curl -s http://127.0.0.1:8799/physics-bank-v4/public/landing
# => 题库总量 / 精品卷 / 含题数计数
```

如需按学科（数学 / 化学 / 生物等）批量部署到新机器，可使用 [跨学科自动化部署提示词](guides/题库v4-跨学科自动化部署提示词.md) 交给 AI 助手执行。

## 配置参考（config.local.json / 环境变量）

| 字段 | 环境变量 | 默认 | 说明 |
|---|---|---|---|
| `dataRoot` | `PB_DATA_ROOT` | — | 题库数据根目录（含 `bank/`） |
| `stateDir` | `PB_STATE_DIR` | `<dataRoot>/.v4` | 运行状态目录 |
| `host` | `PB_HOST` | `127.0.0.1` | 监听地址 |
| `port` | `PB_PORT` | `8799` | 服务端口 |
| `pythonBin` | `PB_PYTHON` | 自动探测 | Python 解释器 |
| `xelatexBin` | `PB_XELATEX` | 自动探测 | xelatex 路径 |
| `gsBin` | `PB_GS` | 自动探测 | Ghostscript 路径 |
| `exportConcurrency` | `PB_EXPORT_CONCURRENCY` | `2` | 导出并发（1–5） |
| `logLevel` | `PB_LOG_LEVEL` | `info` | `debug/info/warn/error` |
| `devGuard` / `prodDataRoot` | `PB_V4_DEV_GUARD` / `PB_PROD_DATA_ROOT` | 关 | 开发隔离保护，生产无需配置 |
| `model.baseUrl` / `model.apiKey` / `model.model` | `PB_MODEL_BASE_URL` / `PB_MODEL_API_KEY` / `PB_MODEL` | 空 | 可选默认模型配置（一般直接在界面配置外部模型） |
| `v4Enabled` | `PB_V4` | `false` | 是否启用 v4 路由；macOS `service.sh` 会自动置 `1` |

## 日常运维

**备份**（轻量，推荐每次升级前）：

- 题库数据：`工具箱/试卷/papers.json`（及 `.bak`）
- 状态目录：`<stateDir>/`（账号、审计、收藏、纠错、dsh 外部模型配置等，通常几 MB）
- 配置：`~/.physics-bank-v4/config.local.json`
- 题目本体在 `bank/`，大容量建议用文件系统快照 / 整库备份；程序代码由 Git 管理。

**升级 / 回滚**：

```bash
# 升级（先停服务，备份上述三项）
git fetch --tags origin
git checkout v4.0.x        # 目标标签
./scripts/service.sh restart
# 回滚到上一标签同理
git checkout v4.0.y && ./scripts/service.sh restart
```

**端口被占用**：先 `./scripts/service.sh status` 确认是否本服务；不要直接杀未知进程。

## 安全说明

- 服务默认只监听本机 `127.0.0.1:8799`，如需局域网访问请自行加反向代理与 HTTPS，并注意账号口令强度。
- 登录口令使用 scrypt 哈希存储；会话 Cookie `HttpOnly`；写接口强制 CSRF 校验（除明确的非浏览器自请求例外）。
- 学生答案防护：统一开关 × 按卷覆盖 × 响应投影；`/physics-bank/asset` 对教师 / 学生只放行题图（`<题号>/fig/<图片>`），源文件 `q.tex` / `meta.yml` 仅管理员可读；学生导出的 PDF 恒不含答案。
- 任何密钥（外部模型 API Key、管理员口令、`config.local.json`、`external-models.json`、`solver-web/config.local.js`）都被 `.gitignore` 排除，请勿手工提交。

## 常用命令

```bash
./scripts/service.sh start|stop|restart|status|health|logs|url   # macOS
node scripts/service-cli.cjs start|stop|restart|status|health|logs # 通用（需 PB_V4=1 / PB_CONFIG）
node scripts/v4-doctor.mjs              # v4 体检
node scripts/v4-admin-cli.mjs list      # 账号列表 / reset-password / create-admin
node scripts/deps-python.cjs            # 安装可选 Python 依赖到 deps/python
bash scripts/check-v4.sh               # 开发：门禁（语法 / 硬编码 / 单元与集成测试 / doctor）
```

## 开发与文档

- 部署与配置：本 README；跨学科自动部署：[guides/题库v4-跨学科自动化部署提示词.md](guides/题库v4-跨学科自动化部署提示词.md)
- 开发说明：[guides/v4-开发说明.md](guides/v4-开发说明.md)（架构、模块、里程碑与接口说明）
- 测试：`tests/v4/unit`、`tests/v4/integration`（Node 内置测试运行器，无第三方依赖）；测试宿主基于临时数据目录与临时端口，不触碰生产数据。

## 开源与许可

- 代码采用 [MIT License](LICENSE)。
- `runtime/v2/vendor/`、`solver-web/vendor/` 内为第三方工具链与库（KaTeX 等），遵循各自原有开源许可。
- 题库数据、题目内容、试题图片版权归原作者 / 使用者所有，本仓库不包含亦不提供。

## 免责声明

本项目供教学研究与学习交流使用。使用者需自行准备题库数据与模型 API Key，并遵守所在地区法律法规及第三方服务条款。
