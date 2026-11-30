> **Language:** [English](../docker-quickstart.md) | 中文版

# 跨平台 Docker Compose 一键启动指南

只需安装 Docker Desktop（Windows / macOS，支持 Apple Silicon 与 Intel）或 Docker Engine + Compose v2（Linux），**无需在宿主机安装 Node.js、MariaDB 或 XAMPP**，在仓库根目录执行一条命令即可启动完整票务栈：

```sh
docker compose up --build
```

编排定义见 [docker-compose.yml](../../docker-compose.yml)，共包含四个容器服务：

| 服务 | 本机访问地址 / 端口 | 说明 |
|---|---|---|
| `mariadb` | `127.0.0.1:3307` | MariaDB 10.11（`utf8mb4`），首次启动自动导入 [schema.sql](../../database/schema.sql) 与 [seed.sql](../../database/seed.sql) 到持久卷 `mariadb_data`，避开宿主机 `3306` 冲突 |
| `api` | `http://127.0.0.1:3000/health` | Node.js 22 Express API（`DB_POOL=20`），等待数据库健康检查就绪后启动 |
| `web-user` | `http://127.0.0.1:8080` | 用户购票端（Vue 3 + Nginx），通过 [docker-nginx.conf](../../deploy/docker-nginx.conf) 同源反代 `/api/` 与 `/api/ws` |
| `web-admin` | `http://127.0.0.1:8081` | 管理与验票端（Vue 3 + Nginx），同源反代 `/api/` 与 `/api/ws` |

内置演示账号（`buyer01`–`buyer30`、`admin`、`checker01`–`checker03`）密码均为 `Demo@1234`，详细操作步骤见 [基本功能操作指南](user-operation-guide.md)。

## 自定义配置（可选）

如需修改映射端口、数据库密码、密钥或启用限流（`RATE_LIMIT_MAX`），先将 [.env.docker.example](../../.env.docker.example) 复制为仓库根目录的 `.env` 后再启动。

## 停止与重置

- 停止服务并保留数据库持久卷：
  ```sh
  docker compose down
  ```
- 清除数据卷并重新按当前时间导入演示种子：
  ```sh
  docker compose down -v && docker compose up --build
  ```
