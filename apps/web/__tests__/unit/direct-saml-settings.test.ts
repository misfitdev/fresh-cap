import { beforeEach, expect, it, vi } from "vitest";
import { saveDirectSamlSettings } from "@/actions/organization/direct-saml";

const mocks = vi.hoisted(() => ({
	user: vi.fn(),
	workspace: vi.fn(),
	parse: vi.fn(),
	lockedRows: vi.fn(),
	write: vi.fn(),
	revalidate: vi.fn(),
}));
vi.mock("@cap/database/auth/session", () => ({ getCurrentUser: mocks.user }));
vi.mock("@cap/database/auth/saml-login", () => ({
	samlWorkspaceId: mocks.workspace,
	parseSamlProviderSettings: mocks.parse,
	readSamlProviderSettings: () => null,
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("@cap/database", () => ({
	db: () => ({
		transaction: (perform: (tx: unknown) => Promise<boolean>) =>
			perform({
				select: () => ({
					from: () => ({
						where: () => ({ limit: () => ({ for: mocks.lockedRows }) }),
					}),
				}),
				update: () => ({ set: () => ({ where: mocks.write }) }),
			}),
	}),
}));

beforeEach(() => {
	mocks.user.mockResolvedValue({
		id: "local-user",
		activeOrganizationId: "local-workspace",
	});
	mocks.workspace.mockReturnValue("local-workspace");
	mocks.parse.mockReturnValue({
		entryPoint: "https://idp.example/login",
		idpIssuer: "example-idp",
		idpCert: "fixture",
		emailAttribute: "email",
	});
	mocks.lockedRows.mockResolvedValue([{ id: "local-workspace" }]);
});

it("does not write SAML settings unless the authenticated user owns the pinned workspace", async () => {
	mocks.lockedRows.mockResolvedValue([]);
	expect(
		await saveDirectSamlSettings({ status: "idle" }, new FormData()),
	).toMatchObject({ status: "error" });
	expect(mocks.write).not.toHaveBeenCalled();
	mocks.user.mockResolvedValue({
		id: "local-user",
		activeOrganizationId: "other-workspace",
	});
	mocks.lockedRows.mockClear();
	expect(
		await saveDirectSamlSettings({ status: "idle" }, new FormData()),
	).toMatchObject({ status: "error" });
	expect(mocks.lockedRows).not.toHaveBeenCalled();
});

it("saves validated provider settings for the workspace owner", async () => {
	expect(
		await saveDirectSamlSettings({ status: "idle" }, new FormData()),
	).toMatchObject({ status: "saved" });
	expect(mocks.write).toHaveBeenCalledOnce();
	expect(mocks.revalidate).toHaveBeenCalledWith("/login");
});
