import { db } from "@cap/database";
import { getCurrentUser } from "@cap/database/auth/session";
import { hasIntegrationEncryptionKey } from "@cap/database/integration-app-credentials";
import { organizations } from "@cap/database/schema";
import { serverEnv } from "@cap/env";
import { isNull } from "drizzle-orm";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getOrganizationSlackSettings } from "@/actions/organization/slack";
import { getOrganizationStorageSettings } from "@/actions/organization/storage";
import { SlackIntegration } from "./slack-integration";
import { OrganizationStorageIntegrations } from "./storage-integrations";

export const metadata: Metadata = {
	title: "Organization Integrations — Fresh Cap",
};

export default async function OrganizationIntegrationsPage({
	searchParams,
}: {
	searchParams: Promise<{ slack?: string }>;
}) {
	const user = await getCurrentUser();

	if (!user) {
		redirect("/auth/signin");
	}

	if (!user.activeOrganizationId) {
		redirect("/dashboard/caps");
	}

	const settings = await getOrganizationStorageSettings(
		user.activeOrganizationId,
	).catch((error: unknown) => {
		if (
			error instanceof Error &&
			(error.message ===
				"Organization settings are only available to admins and owners" ||
				error.message === "Organization not found")
		) {
			redirect("/dashboard/caps");
		}

		throw error;
	});
	const [slackSettings, workspaces, { slack }] = await Promise.all([
		getOrganizationSlackSettings(user.activeOrganizationId),
		process.env.NEXT_PUBLIC_IS_CAP !== "true" && hasIntegrationEncryptionKey()
			? db()
					.select({ id: organizations.id })
					.from(organizations)
					.where(isNull(organizations.tombstoneAt))
					.limit(2)
			: [],
		searchParams,
	]);
	const credentialOrigin =
		workspaces.length === 1 && workspaces[0]?.id === user.activeOrganizationId
			? new URL(serverEnv().WEB_URL).origin
			: undefined;

	return (
		<div className="flex flex-col gap-4">
			<SlackIntegration
				organizationId={user.activeOrganizationId}
				configured={slackSettings.configured}
				installations={slackSettings.installations}
				clientId={slackSettings.clientId}
				credentialOrigin={credentialOrigin}
				result={slack}
			/>
			<OrganizationStorageIntegrations
				initialSettings={settings}
				credentialOrigin={credentialOrigin}
			/>
		</div>
	);
}
