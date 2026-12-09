import { developerCreditBillingEnabled } from "@/lib/developer-credit-billing-policy";
import { Shell } from "../_components/shell";
import { UploadsProvider } from "../_components/uploads";
import { requireInfraApp, toInfraAppSummary } from "../infra-data";

export default async function InfraAppLayout({
	children,
	params,
}: {
	children: React.ReactNode;
	params: Promise<{ appId: string }>;
}) {
	const { appId } = await params;
	const { app, apps } = await requireInfraApp(appId);

	const billingEnabled = developerCreditBillingEnabled();
	const balanceMicroCredits = app.creditAccount?.balanceMicroCredits ?? 0;

	return (
		<UploadsProvider
			key={app.id}
			appId={app.id}
			balanceMicroCredits={balanceMicroCredits}
			billingEnabled={billingEnabled}
		>
			<Shell
				apps={apps.map(toInfraAppSummary)}
				appId={app.id}
				balanceMicroCredits={balanceMicroCredits}
				billingEnabled={billingEnabled}
			>
				{children}
			</Shell>
		</UploadsProvider>
	);
}
