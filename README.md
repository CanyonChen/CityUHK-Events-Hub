# CityUHK Events Hub

[![Project checks](https://github.com/CanyonChen/CityUHK-Events-Hub/actions/workflows/project-checks.yml/badge.svg)](https://github.com/CanyonChen/CityUHK-Events-Hub/actions/workflows/project-checks.yml)
[![Pages](https://github.com/CanyonChen/CityUHK-Events-Hub/actions/workflows/cityuhk-events-hub-pages.yml/badge.svg)](https://github.com/CanyonChen/CityUHK-Events-Hub/actions/workflows/cityuhk-events-hub-pages.yml)

想报名一场讲座时，学生往往记得主题，却记不起报名链接在哪封邮件里。CityUHK Events Hub 把城大公告平台（CAP）的公开活动整理成一张看板。按活动形式浏览或查看即将截止的报名，就能从活动卡片找到主办方的入口。

**语言** · 简体中文 | [English](README.en.md)
**打开活动看板** · [English](https://canyonchen.github.io/CityUHK-Events-Hub/) · [简体中文](https://canyonchen.github.io/CityUHK-Events-Hub/?lang=zh-cn) · [繁體中文](https://canyonchen.github.io/CityUHK-Events-Hub/?lang=zh-hk)
**演示视频** · [5–8 分钟录屏（Google Drive）](https://drive.google.com/file/d/1oFBAgpA1I60pdXBlYmYtq5BtrqFzQEjF/view?usp=sharing)

## 找活动，也能办活动

- **学生**可以在同一张卡片上查看活动时间、主办方发布的海报和报名或投稿入口。看板每 12 小时尝试同步一次，并显示最近一次成功同步的时间。[城大公告平台](https://cap.cityu.edu.hk/)
- **主办方**可以沿用公告里的报名表。需要分配座位时，也可以自托管票务应用。学生在同一用户端预留座位、查看订单和出示电子票，工作人员登录后台配置场次、票价和座位，并在入场时验票。
- **想先体验选座？** 打开看板中带 `[Demo]` 的演出，可查看不同场次的座位图和各区上座率。线上示例只读，完整预订和出票流程在自托管应用中运行，付款采用模拟支付。

## 本地运行

只预览活动看板需要 Python。完整票务应用使用 Node.js 20+ 和 MariaDB，默认用户端在 `8080`，管理端在 `8081`，API 在 `3000`。

**票务系统资源** · [安装与本地运行指南](docs/local-run-guide.md) · [票务 API 参考](docs/api-contract.md) · [GitHub 源码](https://github.com/CanyonChen/CityUHK-Events-Hub/tree/main)

### 快速开始

```sh
docker compose up --build
```

Windows 上也双击仓库根目录的 `Start-CityUHK Events Hub.bat`，需本机已装 Node.js 与 MariaDB/MySQL。

手动方式，三个终端：

```sh
mysql -u root -p < database/schema.sql
mysql -u root -p < database/seed.sql

cd server && cp .env.example .env && npm ci && npm start
cd web-user && npm ci && npm run serve
cd web-admin && npm ci && npm run serve
```

| 服务 | 地址 | 就绪判据 |
| --- | --- | --- |
| API | http://127.0.0.1:3000/health | 返回 `200` 且 `"db": "ok"` |
| 用户端 | http://127.0.0.1:8080 | 页面可打开 |
| 管理端 | http://127.0.0.1:8081 | 页面可打开 |

Docker 下数据库映射到宿主机 `3307`；需要改端口或口令时把 `.env.docker.example` 复制为 `.env`；重置数据用 `docker compose down -v && docker compose up --build`。

### 管理员怎么登录？

1. 在 Windows 上双击仓库根目录的 `Start-CityUHK Events Hub.bat` 启动票务应用。
2. 从活动看板导航选择 **管理员登录 → 打开本机管理后台**，或直接打开[本机登录页](http://127.0.0.1:8081/login)。[看板管理员入口](https://canyonchen.github.io/CityUHK-Events-Hub/admin/?lang=zh-cn)
3. 使用本地演示账号 **`admin`** 和密码 **`Demo@1234`** 登录。打开 **Performances → Seats** 管理某个场次的座位，或打开 **Orders** 查看订单。仅体验验票可使用 `checker01`，密码相同。

后台支持英文、简体中文和繁体中文。从看板进入时会沿用当前语言，登录前后均可切换。也可直接打开本机对应的登录页：[English](http://127.0.0.1:8081/login?lang=en) · [简体中文](http://127.0.0.1:8081/login?lang=zh-cn) · [繁體中文](http://127.0.0.1:8081/login?lang=zh-hk)。

## 技术栈

| 层次 | 技术 | 端口 |
| --- | --- | --- |
| 公开看板 | 静态 HTML/CSS/JS，GitHub Pages 发布 | 80（Pages） |
| 用户端 / 管理端 | Vue 3.5 + Vue Router 4.5，Vite 5.4 构建 | `8080` / `8081` |
| API | Node.js 20+、Express 4.21、`ws`、`mysql2`、`jsonwebtoken`、`bcryptjs` | `3000` |
| 数据库 | MariaDB 10.11 或 MySQL 8.0+，InnoDB、`utf8mb4`，17 张表 | `3306`（Docker 映射 `3307`） |
| 工具链 | Playwright 1.56.1、Python 3.10+、PowerShell 7 | — |

## 目录结构

```text
pages/       公开看板（GitHub Pages）
server/      Express API：路由、服务、SQL、测试
web-user/    用户端：座位图、订单、票券
web-admin/   管理端与验票台
database/    schema.sql、seed.sql、迁移、校验工具
scripts/     启动、集成检查、基准测试、CAP 同步
docs/        架构、数据库设计、API 契约、各语言指南
shared/      两个前端共用的 API 地址配置
deploy/      Docker 与托管部署的 Nginx 配置
```

## 演示账号

本地种子数据专用，非生产凭据。

| 账号 | 角色 | 用途 |
| --- | --- | --- |
| `buyer01`–`buyer30` | 学生 | 选座、下单、支付、电子票 |
| `admin` | 管理员 | 活动、场次、票价、座位、订单、退款、报表 |
| `checker01`–`checker03` | 验票人员 | 仅对已授权场次验票 |

密码统一为 `Demo@1234`。

## 开发文档

| 想了解什么 | 从哪里开始 |
| --- | --- |
| 公告来源、活动分类与刷新 | [看板代码](pages/) · [CAP 同步脚本](scripts/sync_cap.py) · [发布流程](.github/workflows/cityuhk-events-hub-pages.yml) |
| 票务系统各部分如何协作 | [架构图](docs/system-architecture.svg) · [用户端](web-user/) · [管理端](web-admin/) · [API 服务](server/) |
| 数据表、关系与约束 | [数据库设计](docs/database-design.md) |
| 需求与范围 | [需求说明](docs/requirements-spec.md) |
| 验证功能或复现基准 | [脚本指南](scripts/README.md) |

## 验证与基准

- `server/` 下 `npm test`：资金状态与归属回归、安全、日期处理。
- `./scripts/dev.ps1` 启动全套；`./scripts/smoke.ps1`、`orders_check.ps1`、`admin_check.ps1` 覆盖鉴权、预留/支付/出票与后台操作。
- `node scripts/benchmark_setup.js` 后用 `benchmark.js baseline|indexes|tuned|drop` 对比查询耗时与计划。

基准库（100 场次、20,000 座位、10,000 订单）实测：后台订单分页 25 并发下平均 526.74 ms → 26.63 ms（P95 590.31 → 33.51 ms），销售统计 260.05 → 73.15 ms。详见[数据库优化记录](docs/database-optimization-efficiency_almost.md)。

项目代码采用 [MIT 许可证](LICENSE)。
