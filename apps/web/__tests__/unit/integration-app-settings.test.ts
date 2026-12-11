import { decrypt } from "@cap/database/crypto";
import { Organisation } from "@cap/web-domain";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { saveIntegrationApp } from "@/actions/organization/integration-app";

const mocks = vi.hoisted(() => ({
	user: vi.fn(),
	select: vi.fn(),
	insert: vi.fn(),
	revalidate: vi.fn(),
}));

vi.mock("@cap/env", () => ({
	serverEnv: () => ({ DATABASE_ENCRYPTION_KEY: "ab".repeat(32) }),
}));
vi.mock("@cap/database/auth/session", () => ({ getCurrentUser: mocks.user }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("@cap/database", () => ({
	db: () => ({
		transaction: (
			work: (tx: {
				select: () => unknown;
				insert: () => unknown;
			}) => Promise<unknown>,
		) =>
			work({
				select: () => {
					const rows = Promise.resolve(mocks.select());
					const query = Object.assign(rows, {
						from: () => query,
						where: () => query,
						orderBy: () => query,
						limit: () => query,
						for: () => rows,
					});
					return query;
				},
				insert: () => ({ values: mocks.insert }),
			}),
	}),
}));

const organizationId = Organisation.OrganisationId.make("planera");
const workspace = { id: organizationId, ownerId: "owner" };

beforeEach(() => {
	vi.stubEnv("NEXT_PUBLIC_IS_CAP", "false");
	mocks.user.mockResolvedValue({
		id: "admin",
		activeOrganizationId: organizationId,
	});
	mocks.select
		.mockReturnValueOnce([workspace])
		.mockReturnValueOnce([{ role: "admin" }])
		.mockReturnValue([]);
});

afterEach(() => vi.unstubAllEnvs());

function credentials() {
	const form = new FormData();
	form.set("clientId", "drive-client");
	form.set("clientSecret", "drive-secret");
	return form;
}

it("allows an admin to save encrypted Drive credentials", async () => {
	expect(
		await saveIntegrationApp("googleDrive", organizationId, {}, credentials()),
	).toEqual({ saved: true });
	const [row] = mocks.insert.mock.calls[0] ?? [];
	expect(row).toMatchObject({
		provider: "google-drive-app",
		organizationId,
		installedByUserId: "admin",
	});
	expect(row.encryptedCredentials).not.toContain("drive-secret");
	expect(JSON.parse(await decrypt(row.encryptedCredentials))).toEqual({
		clientId: "drive-client",
		clientSecret: "drive-secret",
	});
});

it("refuses a workspace member", async () => {
	mocks.select
		.mockReset()
		.mockReturnValueOnce([workspace])
		.mockReturnValueOnce([{ role: "member" }]);
	expect(
		await saveIntegrationApp("googleDrive", organizationId, {}, credentials()),
	).toHaveProperty("error");
	expect(mocks.insert).not.toHaveBeenCalled();
});

it("leaves instance-wide credentials to the operator on a multi-workspace server", async () => {
	mocks.select
		.mockReset()
		.mockReturnValueOnce([workspace, { id: "another-workspace" }]);
	expect(
		await saveIntegrationApp("googleDrive", organizationId, {}, credentials()),
	).toHaveProperty("error");
	expect(mocks.insert).not.toHaveBeenCalled();
});
