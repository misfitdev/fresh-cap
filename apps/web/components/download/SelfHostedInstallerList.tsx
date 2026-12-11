"use client";

import { useDetectPlatform } from "hooks/useDetectPlatform";
import { ArrowDownToLine, ArrowLeft, ArrowUpRight } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useId } from "react";
import { AppleGlyph, WindowsLogo } from "@/components/pages/HomeTwo/glyphs";

type Installer = { platform: string; label: string; href: string };

export function SelfHostedDownload({
	installers,
	version,
}: {
	installers: Installer[];
	version: string | null;
}) {
	const headingId = useId();
	return (
		<main className="fresh-download">
			<header className="fresh-download-nav">
				<Link href="/dashboard">
					<ArrowLeft size={16} aria-hidden="true" />
					Dashboard
				</Link>
			</header>
			<section className="fresh-download-content" aria-labelledby={headingId}>
				<div className="fresh-download-heading">
					<Image src="/cap-icon.svg" alt="" width={64} height={64} preload />
					<h1 id={headingId}>Download Fresh Cap</h1>
					<p>The desktop app for recording and sharing with your workspace.</p>
				</div>
				<SelfHostedInstallerList installers={installers} />
				<footer className="fresh-download-footer">
					<span>
						Based on{" "}
						<a href="https://github.com/CapSoftware/Cap">Cap by Cap Software</a>
					</span>
					{version && (
						<a
							href={`https://github.com/misfitdev/fresh-cap/releases/tag/fresh-v${version}`}
						>
							Version {version}
							<ArrowUpRight size={14} aria-hidden="true" />
						</a>
					)}
				</footer>
			</section>
		</main>
	);
}

export function SelfHostedInstallerList({
	installers,
}: {
	installers: Installer[];
}) {
	const { platform, isIOS, macArchitecture } = useDetectPlatform();
	const available = installers.filter(
		({ platform }) => platform === "macos-arm64" || platform === "windows",
	);
	let recommendedPlatform: string | undefined;
	if (!isIOS) {
		if (platform === "windows") recommendedPlatform = "windows";
		if (platform === "macos" && macArchitecture) {
			recommendedPlatform = `macos-${macArchitecture}`;
		}
	}
	const recommended = available.find(
		(installer) => installer.platform === recommendedPlatform,
	);
	const ordered = recommended
		? [
				recommended,
				...available.filter((installer) => installer !== recommended),
			]
		: available;

	if (!ordered.length) {
		return (
			<div className="fresh-download-empty">
				<h2>Installers are unavailable</h2>
				<p>Ask your workspace admin where to download Fresh Cap.</p>
			</div>
		);
	}

	return (
		<ul className="fresh-download-installers" aria-label="Desktop installers">
			{ordered.map((installer) => {
				const mac = installer.platform === "macos-arm64";
				const name = mac ? "macOS" : "Windows";
				const primary = installer === recommended || ordered.length === 1;
				return (
					<li className="fresh-download-installer" key={installer.platform}>
						<span className="fresh-download-platform-icon" aria-hidden="true">
							{mac ? (
								<AppleGlyph className="size-6" />
							) : (
								<WindowsLogo size={23} />
							)}
						</span>
						<div className="fresh-download-platform">
							<h2>{name}</h2>
							<p>{mac ? "Apple Silicon · DMG" : "x64 · EXE"}</p>
							{installer === recommended && (
								<p className="fresh-download-recommendation">
									Recommended for this device
								</p>
							)}
						</div>
						<a
							href={installer.href}
							className="fresh-download-link"
							data-primary={primary}
							aria-label={`Download for ${mac ? "macOS Apple Silicon" : "Windows x64"}`}
						>
							<ArrowDownToLine size={17} aria-hidden="true" />
							Download
						</a>
					</li>
				);
			})}
		</ul>
	);
}
