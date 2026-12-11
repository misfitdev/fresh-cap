// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { SelfHostedInstallerList } from "@/components/download/SelfHostedInstallerList";

const { detect } = vi.hoisted(() => ({ detect: vi.fn() }));
vi.mock("hooks/useDetectPlatform", () => ({ useDetectPlatform: detect }));

const installers = [
	{ platform: "macos-arm64", label: "Apple Silicon", href: "/mac" },
	{ platform: "windows", label: "Windows", href: "/windows" },
	{ platform: "linux-deb", label: "Linux", href: "/linux" },
];

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

it.each([
	["Windows", "windows", null, false, "/windows"],
	["Apple Silicon", "macos", "arm64", false, "/mac"],
	["Intel Mac", "macos", "x64", false, null],
	["iPad", "macos", null, true, null],
	["Linux", "linux", null, false, null],
	["Mac with unknown architecture", "macos", null, false, null],
])(
	"matches installers on %s using the detected device",
	async (_device, platform, macArchitecture, isIOS, expected) => {
		vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
		detect.mockReturnValue({ platform, macArchitecture, isIOS });
		const container = document.createElement("div");
		const root = createRoot(container);
		await act(async () =>
			root.render(<SelfHostedInstallerList installers={installers} />),
		);
		const links = [...container.querySelectorAll("a")];
		expect(links.map((link) => link.getAttribute("href")).sort()).toEqual([
			"/mac",
			"/windows",
		]);
		if (expected) {
			expect(links[0]?.getAttribute("href")).toBe(expected);
			expect(links[0]?.closest("li")?.textContent).toContain("Recommended");
			expect(links[0]?.dataset.primary).toBe("true");
		} else {
			expect(container.textContent).not.toContain("Recommended");
		}
		await act(async () => root.unmount());
	},
);
