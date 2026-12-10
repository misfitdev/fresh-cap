"use server";

import { randomBytes } from "node:crypto";
import { db } from "@cap/database";
import { getCurrentUser } from "@cap/database/auth/session";
import { normalizeSsoDomain } from "@cap/database/auth/sso";
import { organizations } from "@cap/database/schema";
import type { Organisation } from "@cap/web-domain";
import { eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import {
	directoryAuthorizationDigest,
	environmentDirectoryConfiguration,
	nativeDirectoryWorkspace,
} from "@/lib/sso/native-directory-config";

type State = { token?: string; error?: string };

export async function saveDirectScimSettings(
	organizationId: Organisation.OrganisationId,
	_previous: State,
	form: FormData,
): Promise<State> {
	const user = await getCurrentUser();
	const forbidden = {
		error: "Only the owner of the selected workspace can configure SCIM.",
	};
	if (
		!user ||
		user.activeOrganizationId !== organizationId ||
		environmentDirectoryConfiguration()
	) {
		return forbidden;
	}

	const source = form.get("domains");
	const domains =
		typeof source === "string" && source.length <= 2048
			? source.split(",").map(normalizeSsoDomain)
			: [];
	if (!domains.length || domains.some((domain) => !domain)) {
		return {
			error: "Enter one or more valid email domains separated by commas.",
		};
	}

	const result = await db().transaction(async (tx) => {
		const workspace = await nativeDirectoryWorkspace(tx);
		if (workspace?.id !== organizationId || workspace.ownerId !== user.id) {
			return forbidden;
		}
		if (Boolean(workspace.settings) !== (form.get("intent") === "rotate")) {
			return {
				error: "SCIM settings changed. Reload this page and try again.",
			};
		}
		const token = randomBytes(32).toString("base64url");
		const settings = {
			domains: [...new Set(domains)].join(","),
			tokenHash: directoryAuthorizationDigest(`Bearer ${token}`).toString(
				"hex",
			),
		};
		await tx
			.update(organizations)
			.set({
				metadata: sql`JSON_SET(COALESCE(${organizations.metadata}, JSON_OBJECT()), '$.freshCapScim', CAST(${JSON.stringify(settings)} AS JSON))`,
			})
			.where(eq(organizations.id, organizationId));
		return { token };
	});
	if ("token" in result)
		revalidatePath("/dashboard/settings/organization/security");
	return result;
}
