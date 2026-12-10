import { createHash, randomBytes, X509Certificate } from "node:crypto";
import { serverEnv } from "@cap/env";
import { Organisation, User } from "@cap/web-domain";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "../index.ts";
import { organizationMembers, organizations, users } from "../schema.ts";
import { consumeChallenge, storeChallenge } from "./auth-challenges.ts";
import { isBlockedAccountEmail, normalizeSignInEmail } from "./domain-utils.ts";

export const SAML_PROVIDER_ID = "saml";
export const SAML_GRANT_COOKIE = "__Host-fresh-cap-saml-grant";
export const SAML_LOGIN_TTL_SECONDS = 300;

export type SamlProviderSettings = {
	entryPoint: string;
	idpIssuer: string;
	idpCert: string;
	emailAttribute: string;
};

type SamlWorkspaceTransaction = Pick<ReturnType<typeof db>, "select">;

async function findSamlWorkspace(transaction?: SamlWorkspaceTransaction) {
	if (process.env.NEXT_PUBLIC_IS_CAP === "true") return null;
	const database = transaction ?? db();
	const columns = { id: organizations.id, metadata: organizations.metadata };
	const active = isNull(organizations.tombstoneAt);
	const pinnedId = serverEnv().SAML_ORGANIZATION_ID;
	if (pinnedId) {
		const [pinned] = await database
			.select(columns)
			.from(organizations)
			.where(
				and(
					active,
					eq(organizations.id, Organisation.OrganisationId.make(pinnedId)),
				),
			)
			.limit(1);
		return pinned ?? null;
	}

	const hasProvider = sql<number>`COALESCE(JSON_CONTAINS_PATH(${organizations.metadata}, 'one', '$.freshCapSaml'), 0)`;
	const candidates = database
		.select({ ...columns, hasProvider })
		.from(organizations)
		.where(active)
		.orderBy(desc(hasProvider))
		.limit(2);
	const [first, second] = transaction
		? await candidates.for("update")
		: await candidates;
	if (!first || (second && (!first.hasProvider || second.hasProvider))) {
		return null;
	}
	return first;
}

export async function samlWorkspaceId(transaction?: SamlWorkspaceTransaction) {
	return (await findSamlWorkspace(transaction))?.id ?? null;
}

export function parseSamlProviderSettings(
	input: unknown,
): SamlProviderSettings | null {
	if (!input || typeof input !== "object") return null;
	const { entryPoint, idpIssuer, idpCert, emailAttribute } =
		input as Partial<SamlProviderSettings>;
	if (
		typeof entryPoint !== "string" ||
		entryPoint.length > 2048 ||
		!URL.canParse(entryPoint) ||
		typeof idpIssuer !== "string" ||
		!idpIssuer.trim() ||
		idpIssuer.length > 2048 ||
		typeof idpCert !== "string" ||
		idpCert.length > 16384 ||
		typeof emailAttribute !== "string" ||
		!emailAttribute.trim() ||
		emailAttribute.length > 255
	)
		return null;
	const endpoint = new URL(entryPoint);
	if (
		endpoint.protocol !== "https:" ||
		endpoint.username ||
		endpoint.password ||
		endpoint.hash
	)
		return null;
	const pem = idpCert.replaceAll("\\n", "\n").trim();
	if (
		!/^-----BEGIN CERTIFICATE-----\s+[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----$/.test(
			pem,
		)
	)
		return null;
	try {
		const certificate = new X509Certificate(pem);
		return {
			entryPoint: endpoint.href,
			idpIssuer: idpIssuer.trim(),
			idpCert: certificate.toString(),
			emailAttribute: emailAttribute.trim(),
		};
	} catch {
		return null;
	}
}

export function samlOrigin() {
	const origin = URL.parse(serverEnv().WEB_URL);
	return origin?.protocol === "https:" ? origin.origin : null;
}

function readSamlProviderSettings(metadata: unknown) {
	if (metadata && typeof metadata === "object" && "freshCapSaml" in metadata) {
		return parseSamlProviderSettings(metadata.freshCapSaml);
	}
	const env = serverEnv();
	return parseSamlProviderSettings({
		entryPoint: env.SAML_IDP_SSO_URL,
		idpIssuer: env.SAML_IDP_ENTITY_ID,
		idpCert: env.SAML_IDP_CERT,
		emailAttribute: env.SAML_EMAIL_ATTRIBUTE || "email",
	});
}

export async function getSamlProviderSettings(
	organizationId: Organisation.OrganisationId,
) {
	const workspace = await findSamlWorkspace();
	return workspace?.id === organizationId
		? readSamlProviderSettings(workspace.metadata)
		: null;
}

export async function samlConfiguration() {
	const workspace = await findSamlWorkspace();
	if (!workspace) return null;
	const origin = samlOrigin();
	if (!origin) return null;
	const settings = readSamlProviderSettings(workspace.metadata);
	return settings
		? { ...settings, origin, organizationId: workspace.id }
		: null;
}

function grantChallenge(
	nonce: string,
	configuration: NonNullable<Awaited<ReturnType<typeof samlConfiguration>>>,
) {
	const fingerprint = createHash("sha256")
		.update(JSON.stringify(configuration))
		.digest("base64url");
	return `${fingerprint}.${nonce}`;
}

async function getSamlMember(
	by: { email: string } | { id: User.UserId },
	organizationId: Organisation.OrganisationId,
) {
	const [member] = await db()
		.select({
			id: users.id,
			email: users.email,
			name: users.name,
			image: users.image,
		})
		.from(users)
		.innerJoin(organizationMembers, eq(organizationMembers.userId, users.id))
		.innerJoin(
			organizations,
			eq(organizations.id, organizationMembers.organizationId),
		)
		.where(
			and(
				"email" in by ? eq(users.email, by.email) : eq(users.id, by.id),
				eq(organizations.id, organizationId),
				isNull(organizations.tombstoneAt),
			),
		)
		.limit(1);
	return member && !isBlockedAccountEmail(member.email) ? member : null;
}

export async function issueSamlLoginGrant(
	rawEmail: unknown,
	configuration: NonNullable<Awaited<ReturnType<typeof samlConfiguration>>>,
) {
	const { organizationId } = configuration;
	const email = normalizeSignInEmail(rawEmail);
	if (!email) return null;
	const member = await getSamlMember({ email }, organizationId);
	if (!member || member.email.trim().toLowerCase() !== email) return null;
	const nonce = randomBytes(32).toString("base64url");
	await storeChallenge({
		purpose: "saml_login",
		challenge: grantChallenge(nonce, configuration),
		userId: member.id,
	});
	return `${member.id}.${nonce}`;
}

export async function consumeSamlLoginGrant(grant: string | null) {
	const configuration = await samlConfiguration();
	if (!configuration || !grant || !/^[\w-]{1,64}\.[\w-]{43}$/.test(grant)) {
		return null;
	}
	const [userId, nonce] = grant.split(".");
	if (!userId || !nonce) return null;
	const id = User.UserId.make(userId);
	if (
		!(await consumeChallenge({
			purpose: "saml_login",
			challenge: grantChallenge(nonce, configuration),
			userId: id,
		}))
	) {
		return null;
	}
	return getSamlMember({ id }, configuration.organizationId);
}
