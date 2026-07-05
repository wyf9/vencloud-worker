# Vencloud Worker Port

[English](./README.en.md)

`Vencord/Vencloud` 的 Cloudflare Worker 移植版，完全围绕 Cloudflare 原生生态重构。

## 项目概览

- 运行时使用 `Cloudflare Workers`
- 持久化数据使用 `D1`
- 短期 OAuth state 使用 `KV`
- 保持原版 Vencloud 的主要 HTTP API 兼容性

## 架构

- `D1` 存储用户 secret 与同步设置内容
- `KV` 存储短生命周期的 OAuth state
- `Worker` 对外暴露 Vencloud 兼容接口

## API 覆盖

- `GET /v1`
- `HEAD /v1/settings`
- `GET /v1/settings`
- `PUT /v1/settings`
- `DELETE /v1/settings`
- `DELETE /v1`
- `GET /v1/oauth/settings`
- `GET /v1/oauth/callback`

## 配置

非敏感默认值位于 `wrangler.jsonc`，敏感值通过 Wrangler secret 注入：

```bash
bunx wrangler secret put DISCORD_CLIENT_ID
bunx wrangler secret put DISCORD_CLIENT_SECRET
bunx wrangler secret put PEPPER_SETTINGS
bunx wrangler secret put PEPPER_SECRETS
```

可选变量：

- `ALLOWED_USERS`：逗号分隔的 Discord 用户白名单
- `ALLOWED_ORIGINS`：逗号分隔的 CORS 允许来源
- `ROOT_REDIRECT`：访问 `/` 时的跳转目标
- `SIZE_LIMIT`：设置同步二进制内容的最大字节数
- `DISCORD_REDIRECT_URI`：Discord OAuth 回调地址

本地开发时，可复制 `./.dev.vars.example` 为 `./.dev.vars`，供 `wrangler dev` 注入 secrets。真实 `.dev.vars` 不应提交到仓库。

## 本地开发

1. 安装依赖：`bun install`
2. 复制 `./.dev.vars.example` 为 `./.dev.vars`，并填入本地 secrets
3. 如需联调未来的生产资源，先创建真实的 D1 / KV，并更新 `wrangler.jsonc`
4. 应用本地 D1 迁移：`bun run db:migrate:local`
5. 生成 Worker 类型：`bun run cf-typegen`
6. 启动本地开发：`bun run dev`

默认本地 OAuth 回调地址为 `http://localhost:8787/v1/oauth/callback`。如果你在 Discord Developer Portal 中填写的是别的地址，也要同步修改 `wrangler.jsonc` 里的 `DISCORD_REDIRECT_URI`。

## 详细部署说明

### 1. 前置准备

- 一个已登录的 Cloudflare 账号
- 本机已安装 `bun`
- 已执行 `bun install`
- 已通过 `bunx wrangler login` 登录 Wrangler
- 一个 Discord OAuth 应用，且已拿到 `client id` 和 `client secret`

### 2. 创建 D1 数据库

```bash
bunx wrangler d1 create vencloud
```

保存输出中的：

- `database_name`
- `database_id`

然后将 `wrangler.jsonc` 中 `d1_databases` 的占位值替换为真实值。

### 3. 创建 KV Namespace

```bash
bunx wrangler kv namespace create OAUTH_KV
```

保存输出中的 namespace id，并替换 `wrangler.jsonc` 中 `kv_namespaces[0].id`。

### 4. 修改公开配置

部署前请检查并按你的域名修改 `wrangler.jsonc`：

- `name`：Worker 名称
- `ROOT_REDIRECT`：根路径跳转目标
- `DISCORD_REDIRECT_URI`：必须改成生产可访问的回调地址，例如 `https://your-domain.example/v1/oauth/callback`
- `ALLOWED_USERS`：如需只开放给特定账号，填逗号分隔的 Discord 用户 ID
- `ALLOWED_ORIGINS`：如需自定义 CORS 来源可修改；默认值适配 Discord 客户端环境
- `SIZE_LIMIT`：如果想允许更大的同步设置内容，可按需调整

### 5. 写入生产 secrets

```bash
bunx wrangler secret put DISCORD_CLIENT_ID
bunx wrangler secret put DISCORD_CLIENT_SECRET
bunx wrangler secret put PEPPER_SETTINGS
bunx wrangler secret put PEPPER_SECRETS
```

建议：

- `PEPPER_SETTINGS` 和 `PEPPER_SECRETS` 使用高强度随机字符串
- 不要把 secrets 写进 `wrangler.jsonc`
- 如果上线后更换 pepper，旧数据的哈希键将不再匹配现有记录

### 6. 应用数据库迁移

先本地测试迁移：

```bash
bun run db:migrate:local
```

再将迁移应用到远程数据库：

```bash
bunx wrangler d1 migrations apply vencloud --remote
```

如果你改了数据库名，上面命令里的 `vencloud` 也要同步替换。

### 7. 生成类型并部署

```bash
bun run cf-typegen
bun run deploy
```

### 8. 配置访问域名

部署成功后，通常有两种公开访问方式：

- 使用 Cloudflare 提供的 `*.workers.dev` 域名
- 在自己的 Cloudflare zone 上绑定自定义域名或 route

如果你打算正式接入 Vencord 客户端，推荐使用稳定的 HTTPS 自定义域名，并确保 Discord OAuth 回调地址与实际访问域名完全一致。

### 9. 部署后验证

建议至少验证以下内容：

- `GET /v1` 返回 `{ "ping": "pong" }`
- `GET /v1/oauth/settings` 返回正确的 `clientId` 和 `redirectUri`
- Discord OAuth 回调可以正常换取 secret
- `PUT /v1/settings` 与 `GET /v1/settings` 可正常读写
- `DELETE /v1/settings` 与 `DELETE /v1` 可以清除数据

### 10. 常见问题

- `Discord OAuth is not configured`：通常是 secrets 没写，或 `DISCORD_REDIRECT_URI` 不匹配
- `Invalid code`：通常是 Discord 应用配置里的回调地址与实际访问地址不一致
- `Invalid authorization`：通常是 secret 不匹配，或 pepper 已变更
- D1 / KV 绑定不存在：检查 `wrangler.jsonc` 中的 binding 名称和资源 ID
- 本地正常、线上失败：优先检查生产 secrets、远程 D1 migration 是否真的执行成功

## 说明

- 该移植版保留原 Go 服务的鉴权格式：`base64(secret:userId)`
- 用户标识仍然会先加 pepper，再做 `SHA-1` 哈希后作为 D1 主键字段的一部分，以尽量贴近原始实现
- OAuth state 放在 `KV` 中并设置短 TTL，以保持 Cloudflare 原生实现方式
- 当前依赖已更新到可安装、可运行的最新版本线，并切换为 `bun` 作为包管理器
