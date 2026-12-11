import { constants } from "node:fs";
import { open, stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { ReleaseDownloadKey } from "@/utils/releases";

export const selfHostedInstallers = {
	"macos-arm64": ["macOS · Apple Silicon", "Fresh-Cap-macOS-arm64.dmg"],
	"macos-x64": ["macOS · Intel", "Fresh-Cap-macOS-x64.dmg"],
	windows: ["Windows · x64", "Fresh-Cap-Windows-x64.exe"],
	"linux-deb": ["Linux · Debian / Ubuntu", "Fresh-Cap-Linux-x64.deb"],
	"linux-appimage": ["Linux · AppImage", "Fresh-Cap-Linux-x64.AppImage"],
	"linux-rpm": ["Linux · RPM", "Fresh-Cap-Linux-x64.rpm"],
	"linux-pacman": ["Linux · Arch", "Fresh-Cap-Linux-x64.pkg.tar.zst"],
} satisfies Record<ReleaseDownloadKey, [string, string]>;

const releasePlatforms = ["macos-arm64", "windows"] as const;

export function freshCapDesktopVersion() {
	const version = process.env.FRESH_CAP_DESKTOP_VERSION?.trim();
	return version && /^\d+\.\d+\.\d+(?:-preview\.[1-9]\d*)?$/.test(version)
		? version
		: null;
}

export function pinnedFreshCapInstallers() {
	const version = freshCapDesktopVersion();
	if (!version) return null;
	return releasePlatforms.map((platform) => {
		const [label, filename] = selfHostedInstallers[platform];
		return {
			platform,
			label,
			href: `https://github.com/misfitdev/fresh-cap/releases/download/fresh-v${version}/${filename}`,
		};
	});
}

function installerPath(filename: string) {
	return join(process.env.FRESH_CAP_DOWNLOAD_DIR || "/downloads", filename);
}

function ignoreMissingFile(error: NodeJS.ErrnoException) {
	if (error.code !== "ENOENT") throw error;
	return null;
}

export async function listSelfHostedInstallers() {
	const pinned = pinnedFreshCapInstallers();
	if (pinned) return pinned;

	const installers = await Promise.all(
		Object.entries(selfHostedInstallers).map(
			async ([platform, [label, filename]]) => {
				const info = await stat(installerPath(filename)).catch(
					ignoreMissingFile,
				);
				return info?.isFile() && info.size > 0
					? { platform, label, href: `/download/${platform}` }
					: null;
			},
		),
	);
	return installers.filter((installer) => installer !== null);
}

export async function serveSelfHostedInstaller(platform: ReleaseDownloadKey) {
	const [, filename] = selfHostedInstallers[platform];
	const file = await open(
		installerPath(filename),
		constants.O_RDONLY | constants.O_NONBLOCK,
	).catch(ignoreMissingFile);

	if (file) {
		try {
			const info = await file.stat();
			if (info.isFile() && info.size > 0) {
				const body = Readable.toWeb(
					file.createReadStream(),
				) as ReadableStream<Uint8Array>;
				return new Response(body, {
					headers: {
						"Cache-Control": "no-store",
						"Content-Type": "application/octet-stream",
						"Content-Disposition": `attachment; filename="${filename}"`,
						"Content-Length": String(info.size),
					},
				});
			}
		} catch (error) {
			await file.close();
			throw error;
		}

		await file.close();
	}

	return new Response(
		"This Fresh Cap installer has not been published on this server.",
		{ status: 404, headers: { "Cache-Control": "no-store" } },
	);
}
