import { buildEnv } from "@cap/env";
import type { Metadata } from "next";
import { connection } from "next/server";
import { DownloadPage } from "@/components/pages/DownloadPage";
import { buildMarketingMetadata } from "@/lib/og/url";
import { listSelfHostedInstallers } from "@/lib/self-hosted-downloads";
import { nativeDesktopReleaseIsLive } from "@/utils/native-release";
import { getGitHubReleases } from "@/utils/releases";
import { createBreadcrumbSchema } from "@/utils/web-schema";

export const metadata: Metadata = buildMarketingMetadata({
	title: "Download — Fresh Cap",
	path: "/download",
	ogTitle: "Download Cap for macOS, Windows, Linux & Chrome",
	ogTag: "Download",
});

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
			<main className="wrapper wrapper-sm py-24">
				<h1 className="text-3xl font-semibold">Download Fresh Cap</h1>
				{installers.length ? (
					<ul className="mt-6 space-y-3">
						{installers.map(({ platform, label }) => (
							<li key={platform}>
								<a
									href={`/download/${platform}`}
									className="text-blue-11 underline"
								>
									{label}
								</a>
							</li>
						))}
					</ul>
				) : (
					<p className="mt-4 text-gray-11">
						No desktop installers have been published on this server yet.
					</p>
				)}
			</main>
		);
	}

	const releases = await getGitHubReleases().catch(() => []);
	return (
		<>
			<script type="application/ld+json">
				{JSON.stringify(breadcrumbSchema)}
			</script>
			<script type="application/ld+json">
				{JSON.stringify(downloadPageSchema)}
			</script>
			<DownloadPage nativeReleaseLive={nativeDesktopReleaseIsLive(releases)} />
		</>
	);
}
