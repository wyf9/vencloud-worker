import {
	env,
	createExecutionContext,
	waitOnExecutionContext,
} from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import worker, { issueOAuthState } from "../src/index";

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;
async function sha1Hex(value: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(value));
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function encodeAuth(secret: string, userId: string): string {
	return btoa(`${secret}:${userId}`);
}

async function seedSecret(userId: string, secret: string): Promise<void> {
	const secretHash = await sha1Hex(userId);
	await env.DB.prepare(
		"INSERT OR REPLACE INTO user_secrets (secret_hash, user_id, secret, created_at) VALUES (?1, ?2, ?3, ?4)",
	)
		.bind(secretHash, userId, secret, Date.now())
		.run();
}

async function ensureSchema(): Promise<void> {
	await env.DB.prepare(
		"CREATE TABLE IF NOT EXISTS user_secrets (secret_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, secret TEXT NOT NULL, created_at INTEGER NOT NULL)",
	).run();
	await env.DB.prepare(
		"CREATE UNIQUE INDEX IF NOT EXISTS idx_user_secrets_user_id ON user_secrets(user_id)",
	).run();
	await env.DB.prepare(
		"CREATE TABLE IF NOT EXISTS user_settings (settings_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, value BLOB NOT NULL, written INTEGER NOT NULL)",
	).run();
	await env.DB.prepare(
		"CREATE UNIQUE INDEX IF NOT EXISTS idx_user_settings_user_id ON user_settings(user_id)",
	).run();
	await env.DB.exec("DELETE FROM user_settings; DELETE FROM user_secrets;");
}

describe("Vencloud worker", () => {
	beforeEach(async () => {
		await ensureSchema();
	});

	it("responds to health check", async () => {
		const response = await exports.default.fetch("https://example.com/v1");
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ ping: "pong" });
	});

	it("stores and retrieves settings", async () => {
		await seedSecret("42", "super-secret");

		const putRequest = new IncomingRequest("https://example.com/v1/settings", {
			method: "PUT",
			headers: {
				Authorization: encodeAuth("super-secret", "42"),
				"Content-Type": "application/octet-stream",
			},
			body: new Uint8Array([1, 2, 3, 4]),
		});

		const putCtx = createExecutionContext();
		const putResponse = await worker.fetch(putRequest, env, putCtx);
		await waitOnExecutionContext(putCtx);
		expect(putResponse.status).toBe(200);

		const getRequest = new IncomingRequest("https://example.com/v1/settings", {
			headers: {
				Authorization: encodeAuth("super-secret", "42"),
			},
		});

		const getCtx = createExecutionContext();
		const getResponse = await worker.fetch(getRequest, env, getCtx);
		await waitOnExecutionContext(getCtx);
		expect(getResponse.status).toBe(200);
		expect(new Uint8Array(await getResponse.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]));
		expect(getResponse.headers.get("etag")).toBeTruthy();
	});

	it("issues oauth state in KV", async () => {
		const state = await issueOAuthState(env);
		expect(state).toHaveLength(32);
		const stored = await env.OAUTH_KV.get(`oauth-state:${state}`, "json");
		expect(stored).toBeTruthy();
	});
	});
