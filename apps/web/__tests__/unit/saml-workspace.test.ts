import { samlWorkspaceId } from "@cap/database/auth/saml-login";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	select: vi.fn(),
	rows: vi.fn(),
	lock: vi.fn(),
}));

vi.mock("@cap/database", () => ({ db: () => ({ select: mocks.select }) }));
vi.mock("@cap/env", async (importOriginal) => ({
	...(await importOriginal<typeof import("@cap/env")>()),
	serverEnv: () => ({
		SAML_ORGANIZATION_ID: process.env.SAML_ORGANIZATION_ID,
	}),
}));

beforeEach(() => {
	vi.stubEnv("NEXT_PUBLIC_IS_CAP", "false");
	vi.stubEnv("SAML_ORGANIZATION_ID", undefined);
	const limit = () =>
		Object.assign(Promise.resolve(mocks.rows()), { for: mocks.lock });
	mocks.select.mockReturnValue({
		from: () => ({
			where: () => ({ orderBy: () => ({ limit }), limit }),
		}),
	});
});

afterEach(() => vi.unstubAllEnvs());

const initial = { id: "initial-workspace", metadata: null, hasProvider: 0 };
const other = { id: "other-workspace", metadata: null, hasProvider: 0 };
const configured = { ...initial, hasProvider: 1 };

it("selects the only workspace before its owner configures a provider", async () => {
	mocks.rows.mockReturnValue([initial]);
	await expect(samlWorkspaceId()).resolves.toBe(initial.id);
});

it("keeps the configured workspace after another workspace is created", async () => {
	mocks.rows.mockReturnValue([configured, other]);
	await expect(samlWorkspaceId()).resolves.toBe(configured.id);
});

it.each([
	[initial, other],
	[configured, { ...other, hasProvider: 1 }],
])(
	"requires an explicit selection when workspaces are ambiguous",
	async (first, second) => {
		mocks.rows.mockReturnValue([first, second]);
		await expect(samlWorkspaceId()).resolves.toBeNull();
	},
);

it("honors an existing operator-selected workspace", async () => {
	vi.stubEnv("SAML_ORGANIZATION_ID", other.id);
	mocks.rows.mockReturnValue([other]);
	await expect(samlWorkspaceId()).resolves.toBe(other.id);
});

it("locks the workspace selection when saving inside a transaction", async () => {
	mocks.lock.mockResolvedValue([initial]);
	await expect(samlWorkspaceId({ select: mocks.select })).resolves.toBe(
		initial.id,
	);
	expect(mocks.lock).toHaveBeenCalledWith("update");
});
