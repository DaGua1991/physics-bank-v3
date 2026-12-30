# 物理题库 v3（physics-bank-v3）

本地网站形态的高中物理题库管理系统：题目入库、检索、编辑、组卷导出、判卷与题卡、AI 辅助解析。
**零 npm 依赖**（Node.js 原生 HTTP + 原生 ES Modules 前端），数据保存在你本机的题库目录，服务只监听 `127.0.0.1`。

> 本仓库**只含程序代码**，不包含题库数据、不含任何 API Key / 密码 / 学生信息。题库数据请自备。

## 界面截图

> 以下为本地题库真实运行截图（题库数据为示例，不随仓库提供）。

| 首页 · 题库总览与每日核对 | 题库 / 组卷 · 检索与浏览 |
|---|---|
| ![首页](screenshots/home.png) | ![题库](screenshots/bank.png) |

| 多选题目 · AI 批量求解入口 | 精品卷 · 试卷与文件夹管理 |
|---|---|
| ![AI 批量求解](screenshots/bank-ai-batch.png) | ![精品卷](screenshots/papers.png) |

| 入库 · PDF / 图片 / TeX 扫描 |
|---|
| ![入库](screenshots/intake.png) |

## 功能概览

- **题库管理**：按章节 / 知识点 / 题型 / 难度浏览检索，支持编辑、版本历史、回收站
- **一键入库**：PDF、图片、TeX、Word 导入；PDF 插图自动裁切、题-图配对（调用外部视觉模型）
- **试卷与导出**：组卷、试卷组装、导出 LaTeX / PDF（需本机 TeX 环境）
- **判卷与题卡**：答题卡扫描识别、判卷、答案基准冻结（可选 Python 依赖）
- **求解器（solver-web）**：独立静态页，拍照/截图 → 标准解析（直连 OpenAI 兼容接口，自备 Key）
- **跨平台**：macOS 用 `scripts/service.sh`；Windows 用 `scripts/setup-windows.cmd` 一键部署

## 运行环境

| 依赖 | 版本 | 必需 | 用途 |
|---|---|---|---|
| Node.js | ≥ 18（建议 LTS 20/22） | 是 | 运行 `runtime/server.cjs`，零 npm 依赖 |
| Python | ≥ 3.12（建议 3.13） | 否 | PDF 精确配图、判卷扫描、图片识别（清单见 `deps/python/requirements.txt`） |
| Ghostscript | 9.5+ | 否 | PDF 转图 |
| XeLaTeX（MiKTeX / TeX Live） | 含 `xelatex`、`dvisvgm` | 否 | 公式与图片编译 |
| 现代浏览器（Chrome / Edge） | — | 是 | 访问本地页面 |

## 快速开始

### macOS

```bash
# 1. 启动服务（默认 http://127.0.0.1:8799/physics-bank-v2/）
./scripts/service.sh start
./scripts/service.sh health

# 2. 首次使用：在页面向导里指定题库根目录
#    题库根 = 包含 bank/ 子目录的那一层目录
```

### Windows

把仓库目录解压/克隆后，双击或运行：

```cmd
scripts\setup-windows.cmd
```

一键完成：检查 Node → 安装可选 Python 依赖 → 探测 Ghostscript → 配置检查 → 启动 → 访问验证。
可选参数：`--bank-root "D:\物理题库\physics-bank"`、`--port 8799`、`--dry-run`。
详见 `scripts/setup-windows.cmd --help`。

### 跨学科部署

想把本仓库部署为其他学科（数学 / 化学 / 生物等）的本地题库，可按 [跨学科自动化部署提示词](guides/题库v3-跨学科自动化部署提示词.md) 交给 AI 执行：内含 `subject.config.json` 配置、学科本地化、依赖安装、部署后自动检查脚本（附录 B）与参考实现。

### 环境变量

| 变量 | 用途 | 默认 |
|---|---|---|
| `PHYSICS_BANK_ROOT` | 题库根目录（含 `bank/` 的那一层） | `~/Documents/物理题库/physics-bank` |
| `PB3_STATE_DIR` | 状态目录（`settings.json`、日志、PID） | `~/.physics-bank-v3` |
| `PB3_PORT` | 服务端口 | `8799` |
| `PB3_HOST` | 监听地址 | `127.0.0.1` |
| `PHYSICS_PYTHON` | 指定 Python 解释器 | 自动探测 |
| `GS_BIN` | Ghostscript 可执行文件 | 自动探测（Windows 为 `gswin64c`） |

## 配置模型 API Key

本项目只调用**外部模型 API**（OpenAI 兼容接口，如 DeepSeek），不在本地跑模型。

- **题库主页面**：右上角「设置」中填写 API Key（保存在状态目录）
- **求解器 solver-web**：打开 `solver-web/index.html`，在「设置」里填自备 API Key（只存浏览器 localStorage）
  - 如需启用「服务端默认密钥」模式：复制 `solver-web/config.local.example.js` 为 `solver-web/config.local.js`，填入自己的 `defaultApiKey` 与 `adminPassword`。该文件已被 `.gitignore` 忽略，**不会入库、不会随包发布**。

## 目录结构

```
physics-bank-v3/
├── runtime/                 # 服务本体（入口 runtime/server.cjs）
│   ├── server.cjs           # Node HTTP 宿主（默认 127.0.0.1:8799）
│   ├── platform.cjs         # 跨平台适配（findBinary / pythonBin）
│   ├── config-store.cjs     # 状态目录与配置读写
│   ├── v1/lib/host/         # 路由 / 入库 / 版式 / TeX 导入
│   └── v2/                  # 前端 public/、业务 lib/、tools/、vendor/
├── solver-web/              # 独立静态求解页（自备 API Key）
├── scripts/                 # 启动 / 一键部署 / 依赖安装 / 双副本同步校验
├── deps/python/requirements.txt   # Python 可选依赖清单
└── package.json
```

> 开发记录、设计文档、测试脚本与题库数据不随本仓库发布。

## 常用命令

```bash
npm run start      # 启动服务
npm run health     # 健康检查（/healthz）
npm run status     # 运行状态
npm run restart    # 重启
npm run check:gua-markdown   # 校验 gua-markdown 双副本一致性
```

## 开源与许可

- 代码采用 [MIT License](LICENSE)。
- `runtime/v2/vendor/`、`solver-web/vendor/` 内为第三方工具链与库（KaTeX 等），遵循各自原有的开源许可。
- 题库数据、题目内容、试题图片版权归原作者/使用者所有，本仓库不包含亦不提供。

## 免责声明

本项目供教学研究与学习交流使用。使用者需自行准备题库数据与模型 API Key，并遵守所在地区法律法规及第三方服务条款。
