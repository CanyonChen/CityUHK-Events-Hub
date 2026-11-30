> **Language:** English | [中文版](zh/docker-quickstart.md)

# Cross-Platform Docker Compose Quickstart

Run the entire **CityUHK Events Hub** ticketing stack on **Windows**, **macOS (Apple Silicon & Intel)**, or **Linux** with a single command — no host Node.js, MariaDB, or XAMPP installation required.

## Prerequisites

- Docker Desktop (Windows / macOS) or Docker Engine with Compose v2 (Linux)

## Start the Stack

From the repository root:

```sh
docker compose up --build
```

This builds and starts four services defined in [docker-compose.yml](../docker-compose.yml):

| Service | Host URL / Port | Notes |
|---|---|---|
| `mariadb` | `127.0.0.1:3307` | MariaDB 10.11 (`utf8mb4`), auto-imports [schema.sql](../database/schema.sql) and [seed.sql](../database/seed.sql) into persistent volume `mariadb_data` on first boot |
| `api` | `http://127.0.0.1:3000/health` | Node.js 22 Express API (`DB_POOL=20`), waits for MariaDB healthcheck |
| `web-user` | `http://127.0.0.1:8080` | Vue 3 buyer SPA served by Nginx with same-origin `/api/` & `/api/ws` proxy ([docker-nginx.conf](../deploy/docker-nginx.conf)) |
| `web-admin` | `http://127.0.0.1:8081` | Vue 3 admin & check-in SPA served by Nginx with same-origin `/api/` & `/api/ws` proxy |

Demo accounts (`buyer01`–`buyer30`, `admin`, `checker01`–`checker03`) all use password `Demo@1234`. See [Operation Guide](user-operation-guide.md) for walkthroughs.

## Optional Configuration

Copy [.env.docker.example](../.env.docker.example) to `.env` in the repository root to customize ports, credentials, CORS origins, or optional API rate limiting (`RATE_LIMIT_MAX`).

## Stop and Reset

- Stop containers while preserving database data:
  ```sh
  docker compose down
  ```
- Stop containers and re-seed a fresh database:
  ```sh
  docker compose down -v && docker compose up --build
  ```
