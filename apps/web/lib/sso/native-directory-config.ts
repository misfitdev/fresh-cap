import { createHash, timingSafeEqual } from "node:crypto";
import { db } from "@cap/database";
import { organizations } from "@cap/database/schema";
import { buildEnv, serverEnv } from "@cap/env";
import { Organisation } from "@cap/web-domain";
import { desc, isNull, sql } from "drizzle-orm";
import { z } from "zod";

const directorySettings = z.object({
	domains: z.string().trim().min(1),
	tokenHash: z.string().regex(/^[0-9a-f]{64}$/),
});

export type NativeDirectoryConfiguration = {
	organizationId: Organisation.OrganisationId;
	domains: string;
};

export function environmentDirectoryConfiguration() {
	const { SCIM_BEARER_TOKEN, SCIM_ORGANIZATION_ID, SCIM_EMAIL_DOMAINS } =
		serverEnv();
	if (
		!SCIM_BEARER_TOKEN ||
		SCIM_BEARER_TOKEN.length < 32 ||
		!SCIM_ORGANIZATION_ID ||
		!SCIM_EMAIL_DOMAINS?.trim()
	) {
		return null;
	}
	return {
		token: SCIM_BEARER_TOKEN,
		organizationId: Organisation.OrganisationId.make(SCIM_ORGANIZATION_ID),
		domains: SCIM_EMAIL_DOMAINS,
	};
}

export async function nativeDirectoryWorkspace(
	transaction?: Pick<ReturnType<typeof db>, "select">,
) {
	if (buildEnv.NEXT_PUBLIC_IS_CAP === "true") return null;
	const database = transaction ?? db();
	const configured = sql<number>`COALESCE(JSON_CONTAINS_PATH(${organizations.metadata}, 'one', '$.freshCapScim'), 0)`;
	const query = database
		.select({
			id: organizations.id,
			ownerId: organizations.ownerId,
			metadata: organizations.metadata,
			configured,
		})
		.from(organizations)
		.where(isNull(organizations.tombstoneAt))
		.orderBy(desc(configured), organizations.id)
		.limit(2);
	const [first, second] = transaction ? await query.for("update") : await query;
	if (!first || (second && (!first.configured || second.configured)))
		return null;
	const metadata = first.metadata;
	const settings = directorySettings.safeParse(
		metadata && typeof metadata === "object" && "freshCapScim" in metadata
			? metadata.freshCapScim
			: null,
	);
	return {
		id: first.id,
		ownerId: first.ownerId,
		settings: settings.data ?? null,
	};
}

export function directoryAuthorizationDigest(authorization: string) {
	return createHash("sha256").update(authorization).digest();
}

export async function authenticateNativeDirectory(
	authorization: string | undefined,
): Promise<NativeDirectoryConfiguration | null | undefined> {
	const legacy = environmentDirectoryConfiguration();
	const workspace = legacy ? null : await nativeDirectoryWorkspace();
	const configuration = legacy
		? {
				organizationId: legacy.organizationId,
				domains: legacy.domains,
				digest: directoryAuthorizationDigest(`Bearer ${legacy.token}`),
			}
		: workspace?.settings && {
				organizationId: workspace.id,
				domains: workspace.settings.domains,
				digest: Buffer.from(workspace.settings.tokenHash, "hex"),
			};
	if (!configuration) return undefined;
	if (
		!authorization ||
		!timingSafeEqual(
			directoryAuthorizationDigest(authorization),
			configuration.digest,
		)
	) {
		return null;
	}
	return {
		organizationId: configuration.organizationId,
		domains: configuration.domains,
	};
}
