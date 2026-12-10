import {
	getSamlProviderSettings,
	samlOrigin,
	samlWorkspaceId,
} from "@cap/database/auth/saml-login";
import { getCurrentUser } from "@cap/database/auth/session";
import { buildEnv, serverEnv } from "@cap/env";
import type { Metadata } from "next";
import { redirect, unstable_rethrow } from "next/navigation";
import { getOrganizationAccess } from "@/actions/organization/authorization";
import { getOrganizationDirectorySync } from "@/actions/organization/directory-sync";
import { getOrganizationSsoSettings } from "@/actions/organization/sso";
import {
	environmentDirectoryConfiguration,
	nativeDirectoryWorkspace,
} from "@/lib/sso/native-directory-config";
import { KeyDoodle } from "../_components/doodles";
import {
	SettingsCard,
	SettingsRow,
	SettingsSection,
} from "../_components/settings-ui";
import { ComplianceCard } from "../components/ComplianceCard";
import {
	DirectorySyncCard,
	directorySyncNotAdded,
} from "../components/DirectorySyncCard";
import { DirectSamlForm } from "../components/DirectSamlForm";
import { DirectScimForm } from "../components/DirectScimForm";
import { SignedBaaCard } from "../components/SignedBaaCard";
import { SsoCard } from "../components/SsoCard";

export const metadata: Metadata = {
	title: "Security & Compliance — Fresh Cap",
};

export default async function OrganizationSecurityPage({
	searchParams,
}: {
	searchParams: Promise<{
		sso_checkout?: string | string[];
		organizationId?: string | string[];
	}>;
}) {
	const [user, query] = await Promise.all([getCurrentUser(), searchParams]);
	if (!user) redirect("/auth/signin");
	if (!user.activeOrganizationId) redirect("/dashboard/caps");
	if (buildEnv.NEXT_PUBLIC_IS_CAP !== "true") {
		const allowedWorkspace =
			(await samlWorkspaceId()) === user.activeOrganizationId;
		const environmentScim = environmentDirectoryConfiguration();
		const [access, saml, scim] = await Promise.all([
			getOrganizationAccess(user.id, user.activeOrganizationId),
			allowedWorkspace
				? getSamlProviderSettings(user.activeOrganizationId)
				: null,
			environmentScim ? null : nativeDirectoryWorkspace(),
		]);
		const canConfigure = allowedWorkspace && access?.role === "owner";
		const secure = Boolean(samlOrigin());
		const origin = new URL(serverEnv().WEB_URL).origin;
		const scimSettings = scim?.settings;
		const canConfigureScim =
			scim?.id === user.activeOrganizationId && access?.role === "owner";
		return (
			<SettingsSection title="Identity providers">
				<SettingsCard>
					<SettingsRow
						icon={<KeyDoodle />}
						title="SAML SSO"
						description={
							saml && secure
								? "SAML sign-in is enabled for this workspace."
								: allowedWorkspace
									? "The workspace owner can connect an identity provider."
									: "Direct SAML is available for the only workspace on a new server or for the workspace that already has SAML configured."
						}
					>
						{canConfigure && (
							<DirectSamlForm settings={saml} secure={secure} origin={origin} />
						)}
					</SettingsRow>
					<SettingsRow
						icon={<KeyDoodle />}
						title="SCIM directory provisioning"
						description={
							environmentScim
								? "SCIM is managed through your server environment."
								: canConfigureScim
									? scimSettings
										? "Connect your provisioning client to manage workspace membership."
										: "Generate a token to connect your provisioning client."
									: scim
										? "SCIM is managed by the owner of the selected workspace."
										: "Set up SCIM in the server environment when multiple workspaces exist."
						}
					>
						{canConfigureScim && (
							<DirectScimForm
								key={user.activeOrganizationId}
								organizationId={user.activeOrganizationId}
								endpoint={`${origin}/api/scim/v2`}
								configured={Boolean(scimSettings)}
								domains={scimSettings?.domains ?? ""}
							/>
						)}
					</SettingsRow>
				</SettingsCard>
			</SettingsSection>
		);
	}
	if (
		(query.sso_checkout || query.organizationId) &&
		query.organizationId !== user.activeOrganizationId
	) {
		return (
			<div className="flex flex-col gap-10">
				<SettingsSection title="Add-ons">
					<SettingsCard>
						<SettingsRow
							icon={<KeyDoodle />}
							title="Switch organizations to continue SSO setup"
							description="Choose the organization you were setting up from the organization switcher, then reload this page to refresh its payment and SSO status. If you are already in the correct organization, contact Cap support."
						/>
					</SettingsCard>
				</SettingsSection>
				<ComplianceCard />
			</div>
		);
	}
	let settings: Awaited<ReturnType<typeof getOrganizationSsoSettings>> | null;
	try {
		settings = await getOrganizationSsoSettings(user.activeOrganizationId);
	} catch (error) {
		unstable_rethrow(error);
		settings = null;
	}

	const directorySync = settings?.entitled
		? await getOrganizationDirectorySync(settings.organizationId).catch(
				(error) => {
					unstable_rethrow(error);
					return null;
				},
			)
		: null;

	return (
		<div className="flex flex-col gap-10">
			<SettingsSection anchor="add-ons" title="Add-ons">
				<SettingsCard>
					{settings ? (
						<SsoCard
							key={settings.organizationId}
							initialSettings={settings}
							checkoutSessionId={
								typeof query.sso_checkout === "string"
									? query.sso_checkout
									: undefined
							}
						/>
					) : (
						<SettingsRow
							anchor="sso"
							icon={<KeyDoodle />}
							title="SAML SSO"
							description={
								<>
									Unable to load SAML SSO settings. Reload this page to try
									again. If the problem continues, contact{" "}
									<a className="underline" href="mailto:hello@cap.so">
										hello@cap.so
									</a>{" "}
									for help.
								</>
							}
						/>
					)}
					{settings && (!settings.entitled || directorySync) && (
						<DirectorySyncCard
							key={`directory-${settings.organizationId}`}
							organizationId={settings.organizationId}
							organizationName={settings.organizationName}
							initialStatus={directorySync ?? directorySyncNotAdded}
							requiresSso={!settings.entitled}
						/>
					)}
					<SignedBaaCard />
				</SettingsCard>
			</SettingsSection>
			<ComplianceCard />
		</div>
	);
}
