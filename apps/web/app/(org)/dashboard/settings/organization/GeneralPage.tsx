"use client";

import type { Organisation } from "@cap/web-domain";
import { useDashboardContext } from "../../Contexts";
import { SettingsCard, SettingsSection } from "./_components/settings-ui";
import DeleteOrg from "./components/DeleteOrg";
import { OrganizationDetailsCard } from "./components/OrganizationDetailsCard";

export function GeneralPage({
	primaryOrganization,
}: {
	primaryOrganization: Organisation.OrganisationId | null;
}) {
	const { activeOrganization } = useDashboardContext();
	return (
		<div className="flex flex-col gap-10">
			<OrganizationDetailsCard />
			{activeOrganization &&
				activeOrganization.organization.id !== primaryOrganization && (
					<SettingsSection title="Danger zone">
						<SettingsCard>
							<DeleteOrg />
						</SettingsCard>
					</SettingsSection>
				)}
		</div>
	);
}
