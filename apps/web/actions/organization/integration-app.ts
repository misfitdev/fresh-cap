"use server";

import { db } from "@cap/database";
import { getCurrentUser } from "@cap/database/auth/session";
import { encrypt } from "@cap/database/crypto";
import { nanoId } from "@cap/database/helpers";
import {
	decodeIntegrationAppCredentials,
	environmentIntegrationAppCredentials,
	hasIntegrationEncryptionKey,
	type IntegrationApp,
	integrationAppProviders,
	integrationAppScope,
	parseIntegrationAppCredentials,
} from "@cap/database/integration-app-credentials";
import {
	integrationInstallations,
	organizationMembers,
	organizations,
	storageIntegrations,
} from "@cap/database/schema";
import type { Organisation } from "@cap/web-domain";
import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import {
	canManageOrganizationSettings,
	getEffectiveOrganizationRole,
} from "@/lib/permissions/roles";

type State = { saved?: boolean; error?: string };

export async function saveIntegrationApp(
	app: IntegrationApp,
	organizationId: Organisation.OrganisationId,
	_previous: State,
	form: FormData,
): Promise<State> {
	const user = await getCurrentUser();
	const forbidden = {
		error:
			"Only an owner or admin on a single-workspace self-hosted server can save OAuth app credentials.",
	};
	if (
		!user ||
		user.activeOrganizationId !== organizationId ||
		process.env.NEXT_PUBLIC_IS_CAP === "true" ||
		(app !== "googleDrive" && app !== "slack")
	)
		return forbidden;
	if (!hasIntegrationEncryptionKey()) {
		return {
			error:
				"Set a database encryption key on the server before saving credentials.",
		};
	}

	const credentials = parseIntegrationAppCredentials(app, {
		clientId: form.get("clientId"),
		clientSecret: form.get("clientSecret"),
		signingSecret: app === "slack" ? form.get("signingSecret") : undefined,
	});
	if (!credentials)
		return { error: "Enter all required OAuth app credentials." };

	try {
		const result = await db().transaction(async (tx) => {
			const [workspace, second] = await tx
				.select({ id: organizations.id, ownerId: organizations.ownerId })
				.from(organizations)
				.where(isNull(organizations.tombstoneAt))
				.orderBy(organizations.id)
				.limit(2)
				.for("update");
			if (workspace?.id !== organizationId || second) return forbidden;

			const [member] = await tx
				.select({ role: organizationMembers.role })
				.from(organizationMembers)
				.where(
					and(
						eq(organizationMembers.organizationId, organizationId),
						eq(organizationMembers.userId, user.id),
					),
				)
				.limit(1)
				.for("update");
			if (
				!canManageOrganizationSettings(
					getEffectiveOrganizationRole({
						userId: user.id,
						ownerId: workspace.ownerId,
						memberRole: member?.role,
					}),
				)
			)
				return forbidden;

			const [previous] = await tx
				.select()
				.from(integrationInstallations)
				.where(integrationAppScope(app))
				.for("update");
			if (previous && previous.organizationId !== organizationId)
				return forbidden;
			const current = previous
				? await decodeIntegrationAppCredentials(
						app,
						previous.encryptedCredentials,
					)
				: environmentIntegrationAppCredentials(app);
			if (current && current.clientId !== credentials.clientId) {
				const connected =
					app === "googleDrive"
						? await tx
								.select({ id: storageIntegrations.id })
								.from(storageIntegrations)
								.where(eq(storageIntegrations.provider, "googleDrive"))
								.limit(1)
						: await tx
								.select({ id: integrationInstallations.id })
								.from(integrationInstallations)
								.where(eq(integrationInstallations.provider, "slack"))
								.limit(1);
				if (connected.length) {
					return {
						error:
							app === "googleDrive"
								? "Existing Drive recordings need this OAuth client ID. Rotate its client secret in Google Cloud and keep the client ID."
								: "Disconnect the existing Slack installations before switching to a different Slack app.",
					};
				}
			}

			const encryptedCredentials = await encrypt(JSON.stringify(credentials));
			if (previous) {
				await tx
					.update(integrationInstallations)
					.set({ encryptedCredentials })
					.where(eq(integrationInstallations.id, previous.id));
			} else {
				await tx.insert(integrationInstallations).values({
					id: nanoId(),
					provider: integrationAppProviders[app],
					externalId: "self-hosted",
					displayName:
						app === "googleDrive"
							? "Google Drive OAuth app"
							: "Slack OAuth app",
					organizationId,
					installedByUserId: user.id,
					encryptedCredentials,
					metadata: {},
				});
			}
			return { saved: true };
		});
		if ("saved" in result)
			revalidatePath("/dashboard/settings/organization/integrations");
		return result;
	} catch {
		return { error: "Couldn't save the OAuth app credentials." };
	}
}
