import { buildEnv, serverEnv } from "@cap/env";
import { isNull, sql } from "drizzle-orm";
import { db } from "./index.ts";
import { organizations } from "./schema.ts";

export async function primaryOrganizationId(
	database?: Pick<ReturnType<typeof db>, "select">,
) {
	if (buildEnv.NEXT_PUBLIC_IS_CAP === "true") return null;
	const connection = database ?? db();
	const env = serverEnv();
	const [organization] = await connection
		.select({ id: organizations.id })
		.from(organizations)
		.where(isNull(organizations.tombstoneAt))
		.orderBy(
			sql`CASE
				WHEN ${organizations.id} = ${env.SAML_ORGANIZATION_ID ?? ""} THEN 0
				WHEN ${organizations.id} = ${env.SCIM_ORGANIZATION_ID ?? ""} THEN 1
				WHEN JSON_CONTAINS_PATH(${organizations.metadata}, 'one', '$.freshCapSaml', '$.freshCapScim') = 1 THEN 2
				ELSE 3
			END`,
			organizations.createdAt,
			organizations.id,
		)
		.limit(1);
	return organization?.id ?? null;
}

export const primaryOrganizationDeletionMessage =
	"The default organization cannot be deleted.";
