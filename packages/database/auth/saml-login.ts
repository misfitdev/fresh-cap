import { createHash, randomBytes, X509Certificate } from "node:crypto";
import { serverEnv } from "@cap/env";
import { Organisation, User } from "@cap/web-domain";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { memberSamlRoles } from "../fresh-schema.ts";
import { db } from "../index.ts";
import {
	organizationMembers,
	organizations,
	users,
	videos,
	videoViewerGrants,
} from "../schema.ts";
import { consumeChallenge, storeChallenge } from "./auth-challenges.ts";
import {
	isBlockedAccountEmail,
	isEmailAllowedForSignup,
	normalizeSignInEmail,
} from "./domain-utils.ts";

export const SAML_PROVIDER_ID = "saml";
export const SAML_GRANT_COOKIE = "__Host-fresh-cap-saml-grant";
export const SAML_LOGIN_TTL_SECONDS = 300;

export type SamlProviderSettings = {
	entryPoint: string;
	idpIssuer: string;
	idpCert: string;
	emailAttribute: string;
	firstNameAttribute?: string;
	lastNameAttribute?: string;
	groupMapping?: {
		attribute: string;
		adminGroups: string[];
	};
};

type SamlWorkspaceTransaction = Pick<ReturnType<typeof db>, "select">;

async function findSamlWorkspace(
	transaction?: SamlWorkspaceTransaction,
	lock = transaction !== undefined,
) {
	if (process.env.NEXT_PUBLIC_IS_CAP === "true") return null;
	const database = transaction ?? db();
	const columns = { id: organizations.id, metadata: organizations.metadata };
	const active = isNull(organizations.tombstoneAt);
	const pinnedId = serverEnv().SAML_ORGANIZATION_ID;
	if (pinnedId) {
		const query = database
			.select(columns)
			.from(organizations)
			.where(
				and(
					active,
					eq(organizations.id, Organisation.OrganisationId.make(pinnedId)),
				),
			)
			.limit(1);
		const [pinned] = lock ? await query.for("update") : await query;
		return pinned ?? null;
	}

	const hasProvider = sql<number>`COALESCE(JSON_CONTAINS_PATH(${organizations.metadata}, 'one', '$.freshCapSaml'), 0)`;
	const candidates = database
		.select({ ...columns, hasProvider })
		.from(organizations)
		.where(active)
		.orderBy(desc(hasProvider))
		.limit(2);
	const [first, second] = lock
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

function optionalAttribute(input: unknown) {
	if (input === undefined || input === null || input === "") return undefined;
	if (typeof input !== "string" || input.length > 255) return null;
	return input.trim() || undefined;
}

export function parseSamlGroupMapping(
	input: unknown,
): SamlProviderSettings["groupMapping"] | null {
	if (input === undefined) return undefined;
	if (!input || typeof input !== "object") return null;
	const { attribute, adminGroups } = input as Record<string, unknown>;
	const name = optionalAttribute(attribute);
	if (
		!name ||
		!Array.isArray(adminGroups) ||
		!adminGroups.length ||
		adminGroups.length > 50
	)
		return null;
	if (
		!adminGroups.every(
			(group): group is string =>
				typeof group === "string" &&
				group.trim().length > 0 &&
				group.length <= 255,
		)
	) {
		return null;
	}
	return {
		attribute: name,
		adminGroups: [...new Set(adminGroups.map((group) => group.trim()))].sort(),
	};
}

export function resolveSamlMemberRole(
	mapping: NonNullable<SamlProviderSettings["groupMapping"]>,
	signedGroups: unknown,
) {
	const groups = Array.isArray(signedGroups) ? signedGroups : [signedGroups];
	return groups.some(
		(group) => typeof group === "string" && mapping.adminGroups.includes(group),
	)
		? "admin"
		: "member";
}

export function parseSamlProviderSettings(
	input: unknown,
): SamlProviderSettings | null {
	if (!input || typeof input !== "object") return null;
	const {
		entryPoint,
		idpIssuer,
		idpCert,
		emailAttribute,
		firstNameAttribute,
		lastNameAttribute,
		groupMapping,
	} = input as Partial<SamlProviderSettings>;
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
	const firstName = optionalAttribute(firstNameAttribute);
	const lastName = optionalAttribute(lastNameAttribute);
	const mapping = parseSamlGroupMapping(groupMapping);
	if (firstName === null || lastName === null || mapping === null) return null;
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
			...(firstName ? { firstNameAttribute: firstName } : {}),
			...(lastName ? { lastNameAttribute: lastName } : {}),
			...(mapping ? { groupMapping: mapping } : {}),
		};
	} catch {
		return null;
	}
}

export function samlOrigin() {
	const origin = URL.parse(serverEnv().WEB_URL);
	return origin?.protocol === "https:" ? origin.origin : null;
}

export function readSamlProviderSettings(metadata: unknown) {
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

export async function samlConfiguration(
	transaction?: SamlWorkspaceTransaction,
	lock = transaction !== undefined,
) {
	const workspace = await findSamlWorkspace(transaction, lock);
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
	transaction?: SamlWorkspaceTransaction,
	lock = transaction !== undefined,
) {
	const query = (transaction ?? db())
		.select({
			id: users.id,
			email: users.email,
			name: users.name,
			image: users.image,
			memberId: organizationMembers.id,
			ownerId: organizations.ownerId,
			role: organizationMembers.role,
			roleBeforeSaml: memberSamlRoles.roleBeforeSaml,
		})
		.from(users)
		.innerJoin(organizationMembers, eq(organizationMembers.userId, users.id))
		.leftJoin(
			memberSamlRoles,
			eq(memberSamlRoles.memberId, organizationMembers.id),
		)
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
	const [member] = lock ? await query.for("update") : await query;
	return member && !isBlockedAccountEmail(member.email) ? member : null;
}

export async function samlManagedOrganizationId(
	userId: User.UserId,
	transaction?: SamlWorkspaceTransaction,
) {
	const configuration = await samlConfiguration(transaction, false);
	if (!configuration) return null;
	return (await getSamlMember(
		{ id: userId },
		configuration.organizationId,
		transaction,
		false,
	))
		? configuration.organizationId
		: null;
}

function readClaim(
	attributes: Record<string, unknown>,
	key: string | undefined,
) {
	return key && Object.hasOwn(attributes, key) ? attributes[key] : undefined;
}

function readNameClaim(
	attributes: Record<string, unknown>,
	key: string | undefined,
) {
	const name = readClaim(attributes, key);
	return typeof name === "string" && name.length <= 255
		? name.trim() || undefined
		: undefined;
}

async function hasInvitedViewerAccount(email: string) {
	const [invite] = await db()
		.select({ email: users.email, inviteEmail: videoViewerGrants.email })
		.from(videoViewerGrants)
		.innerJoin(users, eq(users.email, videoViewerGrants.email))
		.innerJoin(videos, eq(videos.id, videoViewerGrants.videoId))
		.innerJoin(organizations, eq(organizations.id, videos.orgId))
		.where(
			and(
				eq(videoViewerGrants.email, email),
				isNull(videoViewerGrants.revokedAt),
				isNull(videos.archivedAt),
				isNull(organizations.tombstoneAt),
			),
		)
		.limit(1);
	return (
		normalizeSignInEmail(invite?.email) === email &&
		normalizeSignInEmail(invite?.inviteEmail) === email
	);
}

export async function samlAccountLoginMethod(
	email: string,
	organizationId: Organisation.OrganisationId,
) {
	if (isBlockedAccountEmail(email)) return null;
	const domains = serverEnv().CAP_ALLOWED_SIGNUP_DOMAINS;
	if (
		(domains?.trim() && isEmailAllowedForSignup(email, domains)) ||
		(await getSamlMember({ email }, organizationId))
	) {
		return "saml";
	}
	return (await hasInvitedViewerAccount(email)) ? "email" : null;
}

export async function issueSamlLoginGrant(
	attributes: Record<string, unknown>,
	configuration: NonNullable<Awaited<ReturnType<typeof samlConfiguration>>>,
) {
	const {
		organizationId,
		emailAttribute,
		firstNameAttribute,
		lastNameAttribute,
		groupMapping,
	} = configuration;
	const email = normalizeSignInEmail(readClaim(attributes, emailAttribute));
	if (!email) return null;
	const nonce = randomBytes(32).toString("base64url");
	const challenge = grantChallenge(nonce, configuration);

	return db().transaction(async (tx) => {
		const current = await samlConfiguration(tx);
		if (!current || grantChallenge(nonce, current) !== challenge) return null;
		const member = await getSamlMember({ email }, organizationId, tx);
		if (!member || member.email.trim().toLowerCase() !== email) return null;
		await tx
			.update(users)
			.set({
				defaultOrgId: organizationId,
				name: readNameClaim(attributes, firstNameAttribute),
				lastName: readNameClaim(attributes, lastNameAttribute),
			})
			.where(eq(users.id, member.id));

		if (
			groupMapping &&
			member.id !== member.ownerId &&
			member.role !== "owner"
		) {
			await tx
				.update(organizationMembers)
				.set({
					role: resolveSamlMemberRole(
						groupMapping,
						readClaim(attributes, groupMapping.attribute),
					),
				})
				.where(eq(organizationMembers.id, member.memberId));
			await tx
				.insert(memberSamlRoles)
				.values({
					memberId: member.memberId,
					roleBeforeSaml: member.roleBeforeSaml ?? member.role,
				})
				.onDuplicateKeyUpdate({
					set: { roleBeforeSaml: sql`${memberSamlRoles.roleBeforeSaml}` },
				});
		}

		await storeChallenge({
			purpose: "saml_login",
			challenge,
			userId: member.id,
			database: tx,
		});
		return `${member.id}.${nonce}`;
	});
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
