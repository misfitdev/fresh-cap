// @vitest-environment jsdom

import { Organisation } from "@cap/web-domain";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { DirectScimForm } from "@/app/(org)/dashboard/settings/organization/components/DirectScimForm";

const { settingsAction, copy, copied } = vi.hoisted(() => ({
	settingsAction: vi.fn(),
	copy: vi.fn(),
	copied: vi.fn(),
}));

vi.mock("@/actions/organization/direct-scim", () => ({
	saveDirectScimSettings: settingsAction,
}));
vi.mock("sonner", () => ({ toast: { success: copied, error: vi.fn() } }));

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

it("copies endpoint and token, saves domains by default, and confirms rotation separately", async () => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	const confirm = vi
		.spyOn(window, "confirm")
		.mockReturnValueOnce(false)
		.mockReturnValueOnce(true);
	vi.stubGlobal("navigator", { clipboard: { writeText: copy } });
	settingsAction
		.mockResolvedValueOnce({ domainsSaved: true })
		.mockResolvedValueOnce({ token: "new-scim-token" });
	const endpoint = "https://cap.example/api/scim/v2";
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	try {
		await act(async () =>
			root.render(
				<DirectScimForm
					organizationId={Organisation.OrganisationId.make("workspace")}
					endpoint={endpoint}
					configured
					domains="example.com"
				/>,
			),
		);
		const button = (label: string) => {
			const match = [...container.querySelectorAll("button")].find(
				(item) => item.textContent?.trim() === label,
			);
			if (!match) throw new Error(`Missing ${label} button`);
			return match;
		};

		await act(async () => button("Copy endpoint").click());
		expect(copy).toHaveBeenLastCalledWith(endpoint);
		expect(copied).toHaveBeenCalledWith("SCIM endpoint copied");
		expect(settingsAction).not.toHaveBeenCalled();

		expect([...container.querySelectorAll('button[type="submit"]')]).toEqual([
			button("Save domains"),
		]);
		await act(async () => container.querySelector("form")?.requestSubmit());
		const domainForm = settingsAction.mock.calls[0]?.[2] as FormData;
		expect(domainForm.get("intent")).toBe("save-domains");
		expect(domainForm.get("domains")).toBe("example.com");
		expect(confirm).not.toHaveBeenCalled();

		await act(async () => button("Rotate token").click());
		expect(settingsAction).toHaveBeenCalledOnce();
		await act(async () => button("Rotate token").click());
		const rotation = settingsAction.mock.calls[1]?.[2] as FormData;
		expect(rotation.get("intent")).toBe("rotate");
		expect(rotation.has("domains")).toBe(false);

		await act(async () => button("Copy token").click());
		expect(copy).toHaveBeenLastCalledWith("new-scim-token");
		expect(settingsAction).toHaveBeenCalledTimes(2);
	} finally {
		await act(async () => root.unmount());
		container.remove();
	}
});
