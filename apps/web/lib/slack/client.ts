import { getIntegrationAppCredentials } from "@cap/database/integration-app-credentials";
import { serverEnv } from "@cap/env";

export const SLACK_BOT_SCOPES = [
	"links:read",
	"links:write",
	"links.embed:write",
] as const;

export const SLACK_DM_SCOPES = ["commands", "chat:write", "im:write"] as const;

export function slackSupportsNotifications(metadata: Record<string, unknown>) {
	const { scopes } = metadata;
	return (
		Array.isArray(scopes) &&
		SLACK_DM_SCOPES.every((scope) => scopes.includes(scope))
	);
}

type SlackConfig = {
	clientId: string;
	clientSecret: string;
	signingSecret: string;
	redirectUrl: string;
};

export type SlackOAuthResult = {
	accessToken: string;
	scope: string;
	botUserId: string | null;
	teamId: string;
	teamName: string;
	enterpriseId: string | null;
};

type SlackApiResponse = {
	ok?: boolean;
	error?: string;
};

export class SlackUnfurlError extends Error {
	readonly retryable: boolean;

	constructor(message: string, retryable: boolean) {
		super(message);
		this.name = "SlackUnfurlError";
		this.retryable = retryable;
	}
}

const sleep = (durationMs: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, durationMs));

const parseSlackResponse = async (response: Response) => {
	let value: unknown;
	try {
		value = await response.json();
	} catch {
		throw new Error(`Slack returned an invalid response (${response.status})`);
	}
	if (!value || typeof value !== "object") {
		throw new Error(`Slack returned an invalid response (${response.status})`);
	}
	return value as SlackApiResponse & Record<string, unknown>;
};

export const getSlackConfig = async (): Promise<SlackConfig | null> => {
	const credentials = await getIntegrationAppCredentials("slack");
	if (!credentials?.signingSecret) return null;

	return {
		clientId: credentials.clientId,
		clientSecret: credentials.clientSecret,
		signingSecret: credentials.signingSecret,
		redirectUrl: new URL(
			"/api/integrations/slack/callback",
			serverEnv().WEB_URL,
		).toString(),
	};
};

export const buildSlackInstallUrl = ({
	config,
	state,
	personalNotifications = false,
}: {
	config: SlackConfig;
	state: string;
	personalNotifications?: boolean;
}) => {
	const url = new URL("https://slack.com/oauth/v2/authorize");
	url.searchParams.set("client_id", config.clientId);
	const scopes = personalNotifications
		? [...SLACK_BOT_SCOPES, ...SLACK_DM_SCOPES]
		: SLACK_BOT_SCOPES;
	url.searchParams.set("scope", scopes.join(","));
	url.searchParams.set("redirect_uri", config.redirectUrl);
	url.searchParams.set("state", state);
	return url.toString();
};

export const exchangeSlackOAuthCode = async ({
	code,
	config,
	fetchImpl = fetch,
}: {
	code: string;
	config: SlackConfig;
	fetchImpl?: typeof fetch;
}): Promise<SlackOAuthResult> => {
	const response = await fetchImpl("https://slack.com/api/oauth.v2.access", {
		method: "POST",
		headers: {
			"Content-Type": "application/x-www-form-urlencoded",
		},
		body: new URLSearchParams({
			client_id: config.clientId,
			client_secret: config.clientSecret,
			code,
			redirect_uri: config.redirectUrl,
		}),
		signal: AbortSignal.timeout(10_000),
	});
	const body = await parseSlackResponse(response);
	if (!response.ok || body.ok !== true) {
		throw new Error(
			`Slack OAuth failed: ${typeof body.error === "string" ? body.error : response.status}`,
		);
	}

	const accessToken = body.access_token;
	const grantedScopes =
		typeof body.scope === "string"
			? body.scope
					.split(",")
					.map((scope) => scope.trim())
					.filter(Boolean)
			: [];
	const team = body.team;
	const enterprise = body.enterprise;
	if (
		typeof accessToken !== "string" ||
		!team ||
		typeof team !== "object" ||
		typeof (team as { id?: unknown }).id !== "string" ||
		typeof (team as { name?: unknown }).name !== "string"
	) {
		throw new Error("Slack OAuth response is missing workspace credentials");
	}
	if (!SLACK_BOT_SCOPES.every((scope) => grantedScopes.includes(scope))) {
		throw new Error("Slack OAuth response is missing required unfurl scopes");
	}

	return {
		accessToken,
		scope: grantedScopes.join(","),
		botUserId: typeof body.bot_user_id === "string" ? body.bot_user_id : null,
		teamId: (team as { id: string }).id,
		teamName: (team as { name: string }).name,
		enterpriseId:
			enterprise &&
			typeof enterprise === "object" &&
			typeof (enterprise as { id?: unknown }).id === "string"
				? (enterprise as { id: string }).id
				: null,
	};
};

export const sendSlackUnfurl = async ({
	token,
	event,
	unfurls,
	fetchImpl = fetch,
	sleepImpl = sleep,
}: {
	token: string;
	event: {
		channel: string;
		messageTs: string;
		unfurlId?: string;
		source?: string;
	};
	unfurls: Record<string, { blocks: unknown[] }>;
	fetchImpl?: typeof fetch;
	sleepImpl?: (durationMs: number) => Promise<void>;
}) => {
	const locator =
		event.unfurlId && event.source
			? { unfurl_id: event.unfurlId, source: event.source }
			: { channel: event.channel, ts: event.messageTs };
	for (let attempt = 1; attempt <= 3; attempt++) {
		try {
			const response = await fetchImpl("https://slack.com/api/chat.unfurl", {
				method: "POST",
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/json; charset=utf-8",
				},
				body: JSON.stringify({
					...locator,
					unfurls,
				}),
				signal: AbortSignal.timeout(10_000),
			});
			const body = await parseSlackResponse(response);
			if (response.ok && body.ok === true) return;

			const retryable = response.status === 429 || response.status >= 500;
			if (!retryable || attempt === 3) {
				throw new SlackUnfurlError(
					`Slack unfurl failed: ${typeof body.error === "string" ? body.error : response.status}`,
					retryable,
				);
			}
			const retryAfterSeconds = Number(response.headers.get("Retry-After"));
			const retryAfterMs =
				Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
					? retryAfterSeconds * 1000
					: attempt * 250;
			await sleepImpl(Math.min(retryAfterMs, 2000));
		} catch (error) {
			if (attempt === 3 || error instanceof SlackUnfurlError) {
				throw error;
			}
			await sleepImpl(attempt * 250);
		}
	}
};

type SlackNotificationResult =
	| { status: "sent" }
	| { status: "rate_limited" }
	| { status: "failed"; error?: string };

export async function sendSlackNotification(input: {
	token: string;
	userId: string;
	text: string;
	fetchImpl?: typeof fetch;
}): Promise<SlackNotificationResult> {
	const call = async (
		method: "conversations.open" | "chat.postMessage",
		fields: Record<string, unknown>,
	) => {
		const response = await (input.fetchImpl ?? fetch)(
			`https://slack.com/api/${method}`,
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${input.token}`,
					"Content-Type": "application/json; charset=utf-8",
				},
				body: JSON.stringify(fields),
				signal: AbortSignal.timeout(10_000),
			},
		);
		if (response.status === 429) return { status: "rate_limited" } as const;
		const body = await parseSlackResponse(response);
		if (!response.ok || body.ok !== true) {
			const error =
				typeof body.error === "string" && /^[a-z0-9_]{1,80}$/.test(body.error)
					? body.error
					: undefined;
			console.warn("[slack] Personal notification rejected", {
				method,
				status: response.status,
				error,
			});
			return { status: "failed", error } as const;
		}
		return { status: "accepted", body } as const;
	};

	const channel = await call("conversations.open", { users: input.userId });
	if (channel.status !== "accepted") return channel;
	const id = (channel.body.channel as { id?: unknown } | undefined)?.id;
	if (typeof id !== "string" || !id.startsWith("D")) {
		return { status: "failed" };
	}
	const result = await call("chat.postMessage", {
		channel: id,
		text: input.text,
		unfurl_links: false,
		unfurl_media: false,
	});
	return result.status === "accepted" ? { status: "sent" } : result;
}
