import { Button } from "@cap/ui";
import type { Metadata } from "next";
import { getContentManagementSetup } from "@/actions/organization/content-transfer";
import {
	SettingsCard,
	SettingsRow,
	SettingsSection,
} from "../_components/settings-ui";
import { ContentManagement } from "./ContentManagement";

export const metadata: Metadata = {
	title: "Content Management — Fresh Cap",
};

export default async function OrganizationContentPage() {
	const setup = await getContentManagementSetup();
	return (
		<>
			<SettingsSection title="Video leads">
				<SettingsCard>
					<SettingsRow
						title="Viewer emails"
						description="Download emails collected from this workspace’s shared videos."
						control={
							<Button
								href="/api/settings/organization/viewer-emails"
								size="sm"
								variant="gray"
							>
								Download CSV
							</Button>
						}
					/>
				</SettingsCard>
			</SettingsSection>
			<ContentManagement initialSetup={setup} />
		</>
	);
}
