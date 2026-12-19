"use server";

import { db } from "@cap/database";
import {
	parseSamlProviderSettings,
	readSamlProviderSettings,
	samlWorkspaceId,
} from "@cap/database/auth/saml-login";
import { getCurrentUser } from "@cap/database/auth/session";
import { memberSamlRoles } from "@cap/database/fresh-schema";
import { organizationMembers, organizations } from "@cap/database/schema";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";

export async function saveDirectSamlSettings(
	_previous: { status: "idle" | "saved" | "error"; message?: string },
	form: FormData,
): Promise<{ status: "idle" | "saved" | "error"; message?: string }> {
	const user = await getCurrentUser();
	const organizationId = user?.activeOrganizationId;
	const forbidden = {
		status: "error",
		message:
			"Only the owner of the configured workspace can change SAML settings.",
	} as const;
	if (!user || !organizationId) return forbidden;

	const groupAttribute = form.get("groupAttribute");
	const groupList = form.get("adminGroups");
	if (typeof groupList === "string" && groupList.length > 12800) {
		return { status: "error", message: "Enter up to 50 administrator groups." };
	}
	const adminGroups =
		typeof groupList === "string"
			? groupList
					.split(/\r?\n/)
					.map((group) => group.trim())
					.filter(Boolean)
			: [];
	const settings = parseSamlProviderSettings({
		entryPoint: form.get("entryPoint"),
		idpIssuer: form.get("idpIssuer"),
		idpCert: form.get("idpCert"),
		emailAttribute: form.get("emailAttribute"),
		firstNameAttribute: form.get("firstNameAttribute"),
		lastNameAttribute: form.get("lastNameAttribute"),
		groupMapping:
			groupAttribute || adminGroups.length
				? {
						attribute: groupAttribute,
						adminGroups,
					}
				: undefined,
	});
	if (!settings) {
		return {
			status: "error",
			message:
				"Check the HTTPS sign-in URL, entity ID, PEM certificate, and attribute names. Group mapping requires an attribute name and up to 50 administrator groups.",
		};
	}

	const saved = await db().transaction(async (tx) => {
		if ((await samlWorkspaceId(tx)) !== organizationId) return false;
		const scope = and(
			eq(organizations.id, organizationId),
			eq(organizations.ownerId, user.id),
			isNull(organizations.tombstoneAt),
		);
		const [ownerWorkspace] = await tx
			.select({ metadata: organizations.metadata })
			.from(organizations)
			.where(scope)
			.limit(1)
			.for("update");
		if (!ownerWorkspace) return false;

		const previous = readSamlProviderSettings(ownerWorkspace.metadata);
		if (
			previous?.groupMapping &&
			JSON.stringify(previous) !== JSON.stringify(settings)
		) {
			const restorable = and(
				eq(organizationMembers.organizationId, organizationId),
				ne(organizationMembers.userId, user.id),
				ne(organizationMembers.role, "owner"),
			);
			await tx.execute(sql`
				UPDATE ${organizationMembers}
				INNER JOIN ${memberSamlRoles}
					ON ${memberSamlRoles.memberId} = ${organizationMembers.id}
				SET ${organizationMembers.role} = ${memberSamlRoles.roleBeforeSaml}
				WHERE ${restorable}
			`);
			await tx.execute(sql`
				DELETE ${memberSamlRoles} FROM ${memberSamlRoles}
				INNER JOIN ${organizationMembers}
					ON ${memberSamlRoles.memberId} = ${organizationMembers.id}
				WHERE ${restorable}
			`);
		}
		await tx
			.update(organizations)
			.set({
				metadata: sql`JSON_SET(COALESCE(${organizations.metadata}, JSON_OBJECT()), '$.freshCapSaml', CAST(${JSON.stringify(settings)} AS JSON))`,
			})
			.where(scope);
		return true;
	});
	if (!saved) return forbidden;
	revalidatePath("/dashboard/settings/organization/security");
	revalidatePath("/login");
	return { status: "saved", message: "SAML settings saved." };
}
