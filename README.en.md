# Vencloud Worker Port

[中文](./README.md)

A Cloudflare Worker port of `Vencord/Vencloud`, rebuilt entirely around the Cloudflare-native ecosystem.

## Overview

- Runtime: `Cloudflare Workers`
- Persistent storage: `D1`
- Short-lived OAuth state: `KV`
- Compatibility with the main Vencloud HTTP API surface

## Architecture

- `D1` stores user secrets and synced settings
- `KV` stores short-lived OAuth state values
- `Worker` exposes a Vencloud-compatible HTTP API

## API Coverage

- `GET /v1`
- `HEAD /v1/settings`
- `GET /v1/settings`
- `PUT /v1/settings`
- `DELETE /v1/settings`
- `DELETE /v1`
- `GET /v1/oauth/settings`
- `GET /v1/oauth/callback`

## Configuration

Non-secret defaults live in `wrangler.jsonc`. Sensitive values should be injected with Wrangler secrets:

```bash
bunx wrangler secret put DISCORD_CLIENT_ID
bunx wrangler secret put DISCORD_CLIENT_SECRET
bunx wrangler secret put PEPPER_SETTINGS
bunx wrangler secret put PEPPER_SECRETS
```

Optional variables:

- `ALLOWED_USERS`: comma-separated Discord user ID allowlist
- `ALLOWED_ORIGINS`: comma-separated CORS allowlist
- `ROOT_REDIRECT`: redirect target for `/`
- `SIZE_LIMIT`: maximum synced settings payload size in bytes
- `DISCORD_REDIRECT_URI`: Discord OAuth callback URL

For local development, copy `./.dev.vars.example` to `./.dev.vars` so `wrangler dev` can inject secrets locally. Do not commit the real file.

## Local Development

1. Install dependencies: `bun install`
2. Copy `./.dev.vars.example` to `./.dev.vars` and fill in local secrets
3. If you want to test against future production resources, create real D1 / KV resources and update `wrangler.jsonc`
4. Apply local D1 migrations: `bun run db:migrate:local`
5. Generate Worker types: `bun run cf-typegen`
6. Start local development: `bun run dev`

The default local OAuth callback URL is `http://localhost:8787/v1/oauth/callback`. If your Discord application uses a different callback URL, update `DISCORD_REDIRECT_URI` in `wrangler.jsonc` as well.

## Detailed Deployment Guide

### 1. Prerequisites

- A logged-in Cloudflare account
- `bun` installed locally
- Dependencies installed via `bun install`
- Wrangler authenticated via `bunx wrangler login`
- A Discord OAuth application with a client ID and client secret

### 2. Create the D1 database

```bash
bunx wrangler d1 create vencloud
```

Save the returned:

- `database_name`
- `database_id`

Then replace the placeholder values under `d1_databases` in `wrangler.jsonc`.

### 3. Create the KV namespace

```bash
bunx wrangler kv namespace create OAUTH_KV
```

Save the returned namespace ID and replace `kv_namespaces[0].id` in `wrangler.jsonc`.

### 4. Update public configuration

Before deployment, review and update these values in `wrangler.jsonc`:

- `name`: Worker name
- `ROOT_REDIRECT`: where `/` should redirect
- `DISCORD_REDIRECT_URI`: must match your real production callback URL, for example `https://your-domain.example/v1/oauth/callback`
- `ALLOWED_USERS`: optional comma-separated Discord user ID allowlist
- `ALLOWED_ORIGINS`: customize if you need a different CORS allowlist; defaults are tuned for Discord client environments
- `SIZE_LIMIT`: increase only if you intentionally want larger synced payloads

### 5. Upload production secrets

```bash
bunx wrangler secret put DISCORD_CLIENT_ID
bunx wrangler secret put DISCORD_CLIENT_SECRET
bunx wrangler secret put PEPPER_SETTINGS
bunx wrangler secret put PEPPER_SECRETS
```

Recommendations:

- Use strong random strings for `PEPPER_SETTINGS` and `PEPPER_SECRETS`
- Never store secrets in `wrangler.jsonc`
- If you rotate peppers after deployment, old hashed keys will no longer resolve to existing records

### 6. Apply database migrations

Test migrations locally first:

```bash
bun run db:migrate:local
```

Then apply them to the remote database:

```bash
bunx wrangler d1 migrations apply vencloud --remote
```

If you rename the database, replace `vencloud` in the command too.

### 7. Generate types and deploy

```bash
bun run cf-typegen
bun run deploy
```

### 8. Expose the Worker publicly

After deployment, you can expose the Worker through either:

- the default `*.workers.dev` domain
- a custom domain or route on your Cloudflare zone

For real Vencloud client usage, a stable HTTPS custom domain is recommended, and the Discord OAuth callback URL must exactly match the domain users actually visit.

### 9. Post-deploy verification

At minimum, verify:

- `GET /v1` returns `{ "ping": "pong" }`
- `GET /v1/oauth/settings` returns the expected `clientId` and `redirectUri`
- the Discord OAuth callback can exchange a code for a secret
- `PUT /v1/settings` and `GET /v1/settings` work correctly
- `DELETE /v1/settings` and `DELETE /v1` remove stored data

### 10. Common issues

- `Discord OAuth is not configured`: secrets are missing or `DISCORD_REDIRECT_URI` is wrong
- `Invalid code`: the callback URL configured in Discord does not match the actual deployed callback URL
- `Invalid authorization`: the secret is wrong, or your peppers changed
- Missing D1 / KV bindings: check resource IDs and binding names in `wrangler.jsonc`
- Works locally but fails remotely: verify production secrets and ensure remote D1 migrations were actually applied

## Notes

- This port preserves the original Go service auth format: `base64(secret:userId)`
- User identifiers are still peppered and SHA-1 hashed before being used as D1 key material, keeping the storage model close to the original implementation
- OAuth state is stored in `KV` with a short TTL to stay Cloudflare-native
- Dependencies have been updated to the latest installable, working versions, and the project now uses `bun` as its package manager
