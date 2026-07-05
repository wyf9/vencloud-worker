type JsonRecord = Record<string, unknown>;

type AppConfig = {
	allowedOrigins: string[];
	allowedUsers: Set<string> | null;
	rootRedirect: string;
	sizeLimit: number;
	pepperSecrets: string;
	pepperSettings: string;
	discordClientId: string;
	discordClientSecret: string;
	discordRedirectUri: string;
};

type SecretRow = {
	secret: string;
};

type SettingRow = {
	value: number[] | ArrayBuffer | Uint8Array;
	written: number;
};

type DiscordAccessTokenResult = {
	access_token?: string;
};

type DiscordUserResult = {
	id?: string;
};

type StoredOauthState = {
	state: string;
	createdAt: number;
};

const DEFAULT_ALLOWED_ORIGINS = [
	"https://discord.com",
	"https://ptb.discord.com",
	"https://canary.discord.com",
	"https://discordapp.com",
	"https://ptb.discordapp.com",
	"https://canary.discordapp.com",
];

const OAUTH_STATE_TTL_SECONDS = 600;

export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		const config = getConfig(env);
		const url = new URL(request.url);
		void ctx;

		try {
			if (request.method === "OPTIONS") {
				return withCors(request, new Response(null, { status: 204 }), config);
			}

			if (url.pathname === "/") {
				return Response.redirect(config.rootRedirect, 303);
			}

			if (request.method === "GET" && url.pathname === "/v1") {
				return withCors(request, json({ ping: "pong" }), config);
			}

			if (request.method === "GET" && url.pathname === "/v1/oauth/settings") {
				ensureOauthConfigured(config);
				return withCors(
					request,
					json({
						clientId: config.discordClientId,
						redirectUri: config.discordRedirectUri,
					}),
					config,
				);
			}

			if (request.method === "GET" && url.pathname === "/v1/oauth/callback") {
				ensureOauthConfigured(config);
				return withCors(request, await handleOAuthCallback(request, env, config), config);
			}

			if (url.pathname === "/v1/settings") {
				const auth = await requireAuth(request, env, config);

				switch (request.method) {
					case "HEAD":
						return withCors(request, await headSettings(env, config, auth.userId), config);
					case "GET":
						return withCors(request, await getSettings(request, env, config, auth.userId), config);
					case "PUT":
						return withCors(request, await putSettings(request, env, config, auth.userId), config);
					case "DELETE":
						return withCors(request, await deleteSettings(env, config, auth.userId), config);
					default:
						return withCors(request, methodNotAllowed(["HEAD", "GET", "PUT", "DELETE"]), config);
				}
			}

			if (request.method === "DELETE" && url.pathname === "/v1") {
				const auth = await requireAuth(request, env, config);
				return withCors(request, await deleteAccount(env, config, auth.userId), config);
			}

			return withCors(request, jsonError(404, "Not found"), config);
		} catch (error) {
			const status = error instanceof HttpError ? error.status : 500;
			const message =
				error instanceof HttpError
					? error.message
					: error instanceof Error
						? error.message
						: "Unknown error";

			console.error(
				JSON.stringify({
					message: "request failed",
					path: url.pathname,
					method: request.method,
					status,
					error: message,
				}),
			);

			return withCors(request, jsonError(status, message), config);
		}
	},
} satisfies ExportedHandler<Env>;

class HttpError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

function getConfig(env: Env): AppConfig {
	const allowedOrigins = splitCsv(env.ALLOWED_ORIGINS).length
		? splitCsv(env.ALLOWED_ORIGINS)
		: DEFAULT_ALLOWED_ORIGINS;

	return {
		allowedOrigins,
		allowedUsers: splitCsv(env.ALLOWED_USERS).length ? new Set(splitCsv(env.ALLOWED_USERS)) : null,
		rootRedirect: env.ROOT_REDIRECT || "https://github.com/Vencord/Vencloud",
		sizeLimit: Number.parseInt(env.SIZE_LIMIT || "24576", 10),
		pepperSecrets: env.PEPPER_SECRETS || "",
		pepperSettings: env.PEPPER_SETTINGS || "",
		discordClientId: env.DISCORD_CLIENT_ID || "",
		discordClientSecret: env.DISCORD_CLIENT_SECRET || "",
		discordRedirectUri: env.DISCORD_REDIRECT_URI || "",
	};
}

function splitCsv(value: string | undefined): string[] {
	return (value || "")
		.split(",")
		.map((item) => item.trim())
		.filter(Boolean);
}

function ensureOauthConfigured(config: AppConfig): void {
	if (!config.discordClientId || !config.discordClientSecret || !config.discordRedirectUri) {
		throw new HttpError(503, "Discord OAuth is not configured");
	}
}

async function requireAuth(request: Request, env: Env, config: AppConfig): Promise<{ userId: string }> {
	const authToken = request.headers.get("Authorization");
	if (!authToken) {
		throw new HttpError(401, "Missing authorization");
	}

	const decoded = decodeBase64(authToken);
	const delimiter = decoded.indexOf(":");
	if (delimiter === -1) {
		throw new HttpError(401, "Invalid authorization");
	}

	const providedSecret = decoded.slice(0, delimiter);
	const userId = decoded.slice(delimiter + 1);
	if (!providedSecret || !userId) {
		throw new HttpError(401, "Invalid authorization");
	}

	const isDelete = request.method === "DELETE";
	if (config.allowedUsers && !isDelete && !config.allowedUsers.has(userId)) {
		throw new HttpError(403, "User is not whitelisted");
	}

	const secretHash = await sha1Hex(config.pepperSecrets + userId);
	const secretRow = await env.DB.prepare("SELECT secret FROM user_secrets WHERE secret_hash = ?1")
		.bind(secretHash)
		.first<SecretRow>();

	if (!secretRow?.secret) {
		throw new HttpError(401, "Invalid authorization");
	}

	const matches = await timingSafeEqualText(providedSecret, secretRow.secret);
	if (!matches) {
		throw new HttpError(401, "Invalid authorization");
	}

	return { userId };
}

async function headSettings(env: Env, config: AppConfig, userId: string): Promise<Response> {
	const settingHash = await sha1Hex(config.pepperSettings + userId);
	const row = await env.DB.prepare("SELECT written FROM user_settings WHERE settings_hash = ?1")
		.bind(settingHash)
		.first<{ written: number }>();

	if (!row) {
		return new Response(null, { status: 404 });
	}

	return new Response(null, {
		status: 204,
		headers: {
			ETag: String(row.written),
		},
	});
	}

async function getSettings(request: Request, env: Env, config: AppConfig, userId: string): Promise<Response> {
	const settingHash = await sha1Hex(config.pepperSettings + userId);
	const row = await env.DB.prepare("SELECT value, written FROM user_settings WHERE settings_hash = ?1")
		.bind(settingHash)
		.first<SettingRow>();

	if (!row) {
		return new Response(null, { status: 404 });
	}

	const etag = String(row.written);
	if (request.headers.get("if-none-match") === etag) {
		return new Response(null, { status: 304, headers: { ETag: etag } });
	}

	const body = row.value instanceof ArrayBuffer
		? row.value
		: row.value instanceof Uint8Array
			? row.value
			: new Uint8Array(row.value);

	return new Response(body as BodyInit, {
		status: 200,
		headers: {
			"Content-Type": "application/octet-stream",
			ETag: etag,
		},
	});
	}

async function putSettings(request: Request, env: Env, config: AppConfig, userId: string): Promise<Response> {
	if (request.headers.get("Content-Type") !== "application/octet-stream") {
		throw new HttpError(415, "Content type must be application/octet-stream");
	}

	const body = await request.arrayBuffer();
	if (body.byteLength > config.sizeLimit) {
		throw new HttpError(413, "Settings are too large");
	}

	const written = Date.now();
	const settingHash = await sha1Hex(config.pepperSettings + userId);

	await env.DB.prepare(
		`INSERT INTO user_settings (settings_hash, user_id, value, written)
		 VALUES (?1, ?2, ?3, ?4)
		 ON CONFLICT(settings_hash) DO UPDATE SET
		   user_id = excluded.user_id,
		   value = excluded.value,
		   written = excluded.written`,
	)
		.bind(settingHash, userId, body, written)
		.run();

	return json({ written });
	}

async function deleteSettings(env: Env, config: AppConfig, userId: string): Promise<Response> {
	const settingHash = await sha1Hex(config.pepperSettings + userId);
	await env.DB.prepare("DELETE FROM user_settings WHERE settings_hash = ?1").bind(settingHash).run();
	return new Response(null, { status: 204 });
	}

async function deleteAccount(env: Env, config: AppConfig, userId: string): Promise<Response> {
	const [settingHash, secretHash] = await Promise.all([
		sha1Hex(config.pepperSettings + userId),
		sha1Hex(config.pepperSecrets + userId),
	]);

	await env.DB.batch([
		env.DB.prepare("DELETE FROM user_settings WHERE settings_hash = ?1").bind(settingHash),
		env.DB.prepare("DELETE FROM user_secrets WHERE secret_hash = ?1").bind(secretHash),
	]);

	return new Response(null, { status: 204 });
	}

async function handleOAuthCallback(request: Request, env: Env, config: AppConfig): Promise<Response> {
	const url = new URL(request.url);
	const code = url.searchParams.get("code");
	if (!code) {
		throw new HttpError(400, "Missing code");
	}

	const state = url.searchParams.get("state");
	if (state) {
		const stateRecord = await env.OAUTH_KV.get(`oauth-state:${state}`, "json") as StoredOauthState | null;
		if (!stateRecord || stateRecord.state !== state) {
			throw new HttpError(400, "Invalid state");
		}
		await env.OAUTH_KV.delete(`oauth-state:${state}`);
	}

	const tokenResponse = await fetch("https://discord.com/api/oauth2/token", {
		method: "POST",
		headers: {
			"Content-Type": "application/x-www-form-urlencoded",
		},
		body: new URLSearchParams({
			client_id: config.discordClientId,
			client_secret: config.discordClientSecret,
			grant_type: "authorization_code",
			code,
			redirect_uri: config.discordRedirectUri,
			scope: "identify",
		}),
	});

	if (!tokenResponse.ok) {
		throw new HttpError(400, "Invalid code");
	}

	const tokenData = (await tokenResponse.json()) as DiscordAccessTokenResult;
	if (!tokenData.access_token) {
		throw new HttpError(500, "Failed to request access token");
	}

	const userResponse = await fetch("https://discord.com/api/users/@me", {
		headers: {
			Authorization: `Bearer ${tokenData.access_token}`,
		},
	});

	if (!userResponse.ok) {
		throw new HttpError(500, "Failed to request user");
	}

	const userData = (await userResponse.json()) as DiscordUserResult;
	const userId = userData.id;
	if (!userId) {
		throw new HttpError(500, "Failed to request user");
	}

	if (config.allowedUsers && !config.allowedUsers.has(userId)) {
		throw new HttpError(403, "User is not whitelisted");
	}

	const secretHash = await sha1Hex(config.pepperSecrets + userId);
	const existing = await env.DB.prepare("SELECT secret FROM user_secrets WHERE secret_hash = ?1")
		.bind(secretHash)
		.first<SecretRow>();

	let secret = existing?.secret;
	if (!secret) {
		secret = randomHex(48);
		await env.DB.prepare(
			`INSERT INTO user_secrets (secret_hash, user_id, secret, created_at)
			 VALUES (?1, ?2, ?3, ?4)`,
		)
			.bind(secretHash, userId, secret, Date.now())
			.run();
	}

	return json({ secret });
	}

function withCors(request: Request, response: Response, config: AppConfig): Response {
	const origin = request.headers.get("Origin");
	const headers = new Headers(response.headers);
	headers.set("Access-Control-Expose-Headers", "ETag");
	headers.set("Access-Control-Allow-Methods", "GET,HEAD,PUT,DELETE,OPTIONS");
	headers.set("Access-Control-Allow-Headers", "Authorization,Content-Type,If-None-Match");
	headers.set("Vary", appendVary(headers.get("Vary"), "Origin"));

	if (origin && config.allowedOrigins.includes(origin)) {
		headers.set("Access-Control-Allow-Origin", origin);
	}

	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
	}

function appendVary(current: string | null, value: string): string {
	if (!current) return value;
	return current.split(",").map((part) => part.trim()).includes(value) ? current : `${current}, ${value}`;
	}

function methodNotAllowed(allowed: string[]): Response {
	return new Response(null, {
		status: 405,
		headers: {
			Allow: allowed.join(", "),
		},
	});
	}

function json(data: JsonRecord, init?: ResponseInit): Response {
	return Response.json(data, init);
	}

function jsonError(status: number, message: string): Response {
	return json({ error: message }, { status });
	}

function decodeBase64(value: string): string {
	try {
		return atob(value);
	} catch {
		throw new HttpError(401, "Invalid authorization");
	}
	}

async function sha1Hex(value: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(value));
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
	}

async function timingSafeEqualText(left: string, right: string): Promise<boolean> {
	const encoder = new TextEncoder();
	const [leftHash, rightHash] = await Promise.all([
		crypto.subtle.digest("SHA-256", encoder.encode(left)),
		crypto.subtle.digest("SHA-256", encoder.encode(right)),
	]);
	const leftBytes = new Uint8Array(leftHash);
	const rightBytes = new Uint8Array(rightHash);
	let diff = 0;
	for (let index = 0; index < leftBytes.length; index++) {
		diff |= leftBytes[index] ^ rightBytes[index];
	}
	return diff === 0;
	}

function randomHex(length: number): string {
	const bytes = new Uint8Array(length);
	crypto.getRandomValues(bytes);
	return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
	}

export async function issueOAuthState(env: Env): Promise<string> {
	const state = randomHex(16);
	await env.OAUTH_KV.put(
		`oauth-state:${state}`,
		JSON.stringify({ state, createdAt: Date.now() } satisfies StoredOauthState),
		{ expirationTtl: OAUTH_STATE_TTL_SECONDS },
	);
	return state;
}
