"use client";

import { useDetectPlatform } from "hooks/useDetectPlatform";

type Installer = { platform: string; label: string; href: string };

export function SelfHostedInstallerList({
	installers,
}: {
	installers: Installer[];
}) {
	const { platform, isIOS, macArchitecture } = useDetectPlatform();
	let recommendedPlatform: string | undefined;
	if (!isIOS) {
		if (platform === "windows") recommendedPlatform = "windows";
		if (platform === "macos" && macArchitecture) {
			recommendedPlatform = `macos-${macArchitecture}`;
		}
	}
	const recommended = installers.find(
		(installer) => installer.platform === recommendedPlatform,
	);
	const ordered = recommended
		? [
				recommended,
				...installers.filter((installer) => installer !== recommended),
			]
		: installers;

	return (
		<ul className="mt-6 space-y-3">
			{ordered.map((installer) => (
				<li key={installer.platform}>
					<a href={installer.href} className="text-blue-11 underline">
						{installer.label}
					</a>
					{installer === recommended && (
						<span className="ml-2 text-sm text-gray-11">
							Recommended for this device
						</span>
					)}
				</li>
			))}
		</ul>
	);
}
