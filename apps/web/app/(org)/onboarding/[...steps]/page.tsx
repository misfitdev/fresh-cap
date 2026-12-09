import { getCurrentUser } from "@cap/database/auth/session";
import { buildEnv } from "@cap/env";
import { redirect } from "next/navigation";
import { CustomDomainPage } from "../components/CustomDomainPage";
import { DownloadPage } from "../components/DownloadPage";
import { InviteTeamPage } from "../components/InviteTeamPage";
import { OrganizationSetupPage } from "../components/OrganizationSetupPage";
import { WelcomePage } from "../components/WelcomePage";

export default async function OnboardingStepPage({
	params,
}: {
	params: Promise<{
		steps: string[];
	}>;
}) {
	const step = (await params).steps[0];
	const showPaidSteps = buildEnv.NEXT_PUBLIC_IS_CAP === "true";

	switch (step) {
		case "welcome":
			return <WelcomePage />;
		case "organization-setup": {
			const user = await getCurrentUser();
			return (
				<OrganizationSetupPage
					firstName={user?.name}
					showPaidSteps={showPaidSteps}
				/>
			);
		}
		case "custom-domain":
			if (!showPaidSteps) redirect("/onboarding/download");
			return <CustomDomainPage />;
		case "invite-team":
			if (!showPaidSteps) redirect("/onboarding/download");
			return <InviteTeamPage />;
		case "download":
			return <DownloadPage />;
		default:
			return null;
	}
}
