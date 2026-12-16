import { buildEnv } from "@cap/env";
import type { User } from "@cap/web-domain";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../index.ts";
import { directoryUsers, organizations } from "../schema.ts";
import { samlManagedOrganizationId } from "./saml-login.ts";

export const NATIVE_DIRECTORY_ID = "fresh-cap-scim";

export async function managedProfileOrganization(
	userId: User.UserId,
	database?: Pick<ReturnType<typeof db>, "select">,
) {
	if (buildEnv.NEXT_PUBLIC_IS_CAP === "true") return null;
	const connection = database ?? db();
	const [directory] = await connection
		.select({ id: organizations.id })
		.from(directoryUsers)
		.innerJoin(
			organizations,
			eq(organizations.id, directoryUsers.organizationId),
		)
		.where(
			and(
				eq(directoryUsers.userId, userId),
				eq(directoryUsers.active, true),
				eq(directoryUsers.directoryId, NATIVE_DIRECTORY_ID),
				isNull(organizations.tombstoneAt),
			),
		)
		.orderBy(organizations.createdAt, organizations.id)
		.limit(1);
	return directory?.id ?? samlManagedOrganizationId(userId, connection);
}
