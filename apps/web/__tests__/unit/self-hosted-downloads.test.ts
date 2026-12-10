import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { GET } from "@/app/(site)/download/[platform]/route";
import { listSelfHostedInstallers } from "@/lib/self-hosted-downloads";

vi.mock("@cap/env", () => ({
	buildEnv: { NEXT_PUBLIC_IS_CAP: "false" },
}));

afterEach(() => vi.unstubAllEnvs());

it.each(["0.6.3", "0.6.4-preview.3"])(
	"links only to the Fresh Cap installers for %s",
	async (version) => {
		vi.stubEnv("FRESH_CAP_DESKTOP_VERSION", version);
		const installers = await listSelfHostedInstallers();
		expect(installers.map(({ platform }) => platform)).toEqual([
			"macos-arm64",
			"windows",
		]);
		expect(installers.map(({ href }) => href)).toEqual([
			`https://github.com/misfitdev/fresh-cap/releases/download/fresh-v${version}/Fresh-Cap-macOS-arm64.dmg`,
			`https://github.com/misfitdev/fresh-cap/releases/download/fresh-v${version}/Fresh-Cap-Windows-x64.exe`,
		]);
	},
);

it.each([
	[
		"apple-silicon",
		"https://github.com/misfitdev/fresh-cap/releases/download/fresh-v0.6.4-preview.3/Fresh-Cap-macOS-arm64.dmg",
	],
	["apple-intel", "https://cap.test/download"],
])("redirects the %s alias for a pinned web image", async (platform, href) => {
	vi.stubEnv("FRESH_CAP_DESKTOP_VERSION", "0.6.4-preview.3");
	const response = await GET(
		new NextRequest(`https://cap.test/download/${platform}`),
		{ params: Promise.resolve({ platform }) },
	);
	expect(response.headers.get("location")).toBe(href);
});
