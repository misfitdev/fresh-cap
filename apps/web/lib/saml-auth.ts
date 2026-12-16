import { randomBytes } from "node:crypto";
import { db } from "@cap/database";
import {
	consumeChallenge,
	hashChallenge,
	storeChallenge,
} from "@cap/database/auth/auth-challenges";
import { normalizeSignInEmail } from "@cap/database/auth/domain-utils";
import {
	issueSamlLoginGrant,
	SAML_GRANT_COOKIE,
	SAML_LOGIN_TTL_SECONDS,
	samlAccountLoginMethod,
	samlConfiguration,
} from "@cap/database/auth/saml-login";
import { authChallenges } from "@cap/database/schema";
import {
	type CacheProvider,
	SAML,
	ValidateInResponseTo,
} from "@node-saml/node-saml";
import { and, eq, gt } from "drizzle-orm";
import { type NextRequest, NextResponse } from "next/server";
import { getSafeNextPath } from "@/app/(org)/safe-next";
import { isRateLimited } from "@/lib/rate-limit";

const SAML_STATE_COOKIE = "__Host-fresh-cap-saml-state";
const SAML_MAX_FORM_BYTES = 192 * 1024;
const cookieOptions = {
	httpOnly: true,
	secure: true,
	path: "/",
	maxAge: SAML_LOGIN_TTL_SECONDS,
} as const;

function requestCache(nonce: string): CacheProvider {
	const purpose = "saml_request";
	const challengeFor = (key: string) => `${nonce}.${key}`;
	const get = async (key: string) => {
		const [row] = await db()
			.select({ createdAt: authChallenges.createdAt })
			.from(authChallenges)
			.where(
				and(
					eq(
						authChallenges.secretHash,
						hashChallenge(purpose, challengeFor(key)),
					),
					eq(authChallenges.purpose, purpose),
					gt(authChallenges.expiresAt, new Date()),
				),
			)
			.limit(1);
		return row?.createdAt.toISOString() ?? null;
	};
	const consume = async (key: string) => {
		const value = await get(key);
		if (!value) return null;
		return (await consumeChallenge({
			purpose,
			challenge: challengeFor(key),
			userId: null,
		}))
			? value
			: null;
	};
	return {
		async saveAsync(key, value) {
			await storeChallenge({
				purpose,
				challenge: challengeFor(key),
				userId: null,
			});
			return { value, createdAt: Date.now() };
		},
		getAsync: get,
		consumeAsync: consume,
		async removeAsync(key) {
			return key && (await consume(key)) ? key : null;
		},
	};
}

function clientFor(
	configuration: NonNullable<Awaited<ReturnType<typeof samlConfiguration>>>,
	nonce: string,
) {
	const issuer = `${configuration.origin}/api/auth/saml/metadata`;
	return new SAML({
		issuer,
		audience: issuer,
		callbackUrl: `${configuration.origin}/api/auth/saml/acs`,
		entryPoint: configuration.entryPoint,
		idpIssuer: configuration.idpIssuer,
		idpCert: configuration.idpCert,
		wantAssertionsSigned: true,
		wantAuthnResponseSigned: false,
		validateInResponseTo: ValidateInResponseTo.always,
		requestIdExpirationPeriodMs: SAML_LOGIN_TTL_SECONDS * 1000,
		maxAssertionAgeMs: SAML_LOGIN_TTL_SECONDS * 1000,
		acceptedClockSkewMs: 30_000,
		disableRequestedAuthnContext: true,
		cacheProvider: requestCache(nonce),
	});
}

async function readSamlForm(request: NextRequest, maxBytes: number) {
	if (
		!request.headers
			.get("content-type")
			?.startsWith("application/x-www-form-urlencoded") ||
		!request.body
	) {
		return null;
	}
	const reader = request.body.getReader();
	const decoder = new TextDecoder();
	let size = 0;
	let body = "";
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > maxBytes) {
			await reader.cancel();
			return null;
		}
		body += decoder.decode(value, { stream: true });
	}
	return new URLSearchParams(body + decoder.decode());
}

export async function handleSamlAuth(
	request: NextRequest,
	action: string | undefined,
) {
	const configuration = await samlConfiguration();
	if (!configuration) return new NextResponse(null, { status: 404 });
	const { origin } = configuration;
	const headers = { "Cache-Control": "no-store" };
	if (request.method === "GET" && action === "metadata") {
		return new NextResponse(
			clientFor(configuration, "").generateServiceProviderMetadata(null),
			{
				headers: { ...headers, "Content-Type": "application/samlmetadata+xml" },
			},
		);
	}
	if (await isRateLimited("rl_auth_sso_start", { headers: request.headers })) {
		return new NextResponse(null, { status: 429, headers });
	}
	if (
		action === "start" &&
		(request.method === "GET" || request.method === "POST")
	) {
		const fields =
			request.method === "POST"
				? await readSamlForm(request, 4096)
				: request.nextUrl.searchParams;
		const next = getSafeNextPath(fields?.get("next"), origin);
		const email =
			request.method === "POST"
				? normalizeSignInEmail(fields?.get("email"))
				: null;
		if (
			request.method === "POST" &&
			(!email ||
				(await samlAccountLoginMethod(email, configuration.organizationId)) !==
					"saml")
		) {
			const login = new URL("/login", origin);
			login.searchParams.set("next", next);
			login.searchParams.set("error", "SsoSignInFailed");
			return NextResponse.redirect(login, { status: 303, headers });
		}
		const nonce = randomBytes(32).toString("base64url");
		const destination = await clientFor(
			configuration,
			nonce,
		).getAuthorizeUrlAsync(
			"",
			email ? { additionalParams: { login_hint: email } } : undefined,
		);
		const response = NextResponse.redirect(destination, {
			status: 303,
			headers,
		});
		response.cookies.set(
			SAML_STATE_COOKIE,
			`${nonce}.${next.length <= 1024 ? next : "/dashboard"}`,
			{
				...cookieOptions,
				sameSite: "none",
			},
		);
		return response;
	}
	if (request.method !== "POST" || action !== "acs") {
		return new NextResponse(null, { status: 404, headers });
	}

	const state = request.cookies.get(SAML_STATE_COOKIE)?.value;
	const match = state?.match(/^([\w-]{43})\.(.{1,1024})$/);
	const [nonce, returnTo] = [match?.[1], match?.[2]];
	const login = new URL("/login", origin);
	login.searchParams.set("next", getSafeNextPath(returnTo, origin));
	let grant: string | null = null;
	try {
		const form = nonce
			? await readSamlForm(request, SAML_MAX_FORM_BYTES)
			: null;
		const [SAMLResponse, ...duplicates] = form?.getAll("SAMLResponse") ?? [];
		if (nonce && SAMLResponse && !duplicates.length) {
			const { profile } = await clientFor(
				configuration,
				nonce,
			).validatePostResponseAsync({ SAMLResponse });
			const attributes = profile?.attributes;
			if (attributes && typeof attributes === "object") {
				grant = await issueSamlLoginGrant(
					attributes as Record<string, unknown>,
					configuration,
				);
			}
		}
	} catch {
		grant = null;
	}
	login.searchParams.set(
		grant ? "saml" : "error",
		grant ? "1" : "SsoSignInFailed",
	);
	const response = NextResponse.redirect(login, { status: 303, headers });
	response.cookies.set(SAML_STATE_COOKIE, "", {
		...cookieOptions,
		sameSite: "none",
		maxAge: 0,
	});
	if (grant)
		response.cookies.set(SAML_GRANT_COOKIE, grant, {
			...cookieOptions,
			sameSite: "lax",
		});
	return response;
}
