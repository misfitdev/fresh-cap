import { buildEnv } from "@cap/env";
import type { Metadata } from "next";
import { connection } from "next/server";
import { SelfHostedDownload } from "@/components/download/SelfHostedInstallerList";
import { DownloadPage } from "@/components/pages/DownloadPage";
import { buildMarketingMetadata } from "@/lib/og/url";
import {
	freshCapDesktopVersion,
	listSelfHostedInstallers,
} from "@/lib/self-hosted-downloads";
import { nativeDesktopReleaseIsLive } from "@/utils/native-release";
import { getGitHubReleases } from "@/utils/releases";
import { createBreadcrumbSchema } from "@/utils/web-schema";
import MarketingLayout from "../../(site)/layout";
import "./self-hosted-download.css";

export const metadata: Metadata =
	buildEnv.NEXT_PUBLIC_IS_CAP === "true"
		? buildMarketingMetadata({
				title: "Download — Fresh Cap",
				path: "/download",
				ogTitle: "Download Cap for macOS, Windows, Linux & Chrome",
				ogTag: "Download",
			})
		: {
				title: "Download Fresh Cap",
				description: "Download Fresh Cap for Apple Silicon and Windows x64.",
			};

export const revalidate = 60;

const breadcrumbSchema = createBreadcrumbSchema([
	{ name: "Home", url: "https://cap.so" },
	{ name: "Download", url: "https://cap.so/download" },
]);

const downloadPageSchema = {
	"@context": "https://schema.org",
	"@graph": [
		{
			"@type": "WebPage",
			"@id": "https://cap.so/download#webpage",
			url: "https://cap.so/download",
			name: "Download Cap",
			isPartOf: { "@id": "https://cap.so/#website" },
			mainEntity: { "@id": "https://cap.so/#software" },
			inLanguage: "en",
		},
		{
			"@type": "SoftwareApplication",
			"@id": "https://cap.so/#software",
			name: "Cap",
			url: "https://cap.so",
			description: "Cap Desktop is a native app for macOS, Windows and Linux.",
			applicationCategory: "MultimediaApplication",
			operatingSystem: ["macOS", "Windows", "Linux"],
			downloadUrl: "https://cap.so/download",
			publisher: { "@id": "https://cap.so/#organization" },
		},
	],
};

export default async function App() {
	if (buildEnv.NEXT_PUBLIC_IS_CAP !== "true") {
		await connection();
		const installers = await listSelfHostedInstallers();
		return (
			<SelfHostedDownload
				installers={installers}
				version={freshCapDesktopVersion()}
			/>
		);
	}

	const releases = await getGitHubReleases().catch(() => []);
	return (
		<MarketingLayout>
			<script type="application/ld+json">
				{JSON.stringify(breadcrumbSchema)}
			</script>
			<script type="application/ld+json">
				{JSON.stringify(downloadPageSchema)}
			</script>
			<DownloadPage nativeReleaseLive={nativeDesktopReleaseIsLive(releases)} />
		</MarketingLayout>
	);
}
