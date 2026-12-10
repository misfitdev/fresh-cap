"use server";

import { db } from "@cap/database";
import {
	parseSamlProviderSettings,
	samlWorkspaceId,
} from "@cap/database/auth/saml-login";
import { getCurrentUser } from "@cap/database/auth/session";
import { organizations } from "@cap/database/schema";
import { and, eq, isNull, sql } from "drizzle-orm";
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

	const settings = parseSamlProviderSettings({
		entryPoint: form.get("entryPoint"),
		idpIssuer: form.get("idpIssuer"),
		idpCert: form.get("idpCert"),
		emailAttribute: form.get("emailAttribute"),
	});
	if (!settings) {
		return {
			status: "error",
			message:
				"Enter an HTTPS sign-in URL, your provider’s entity ID, one PEM signing certificate, and the email attribute name.",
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
			.select({ id: organizations.id })
			.from(organizations)
			.where(scope)
			.limit(1)
			.for("update");
		if (!ownerWorkspace) return false;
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
