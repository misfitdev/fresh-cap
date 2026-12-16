import {
	parseSamlGroupMapping,
	resolveSamlMemberRole,
	samlAccountLoginMethod,
	samlWorkspaceId,
} from "@cap/database/auth/saml-login";
import { users, videoViewerGrants } from "@cap/database/schema";
import { Organisation } from "@cap/web-domain";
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
		CAP_ALLOWED_SIGNUP_DOMAINS: process.env.CAP_ALLOWED_SIGNUP_DOMAINS,
		CAP_BLOCKED_SIGNUP_DOMAINS: process.env.CAP_BLOCKED_SIGNUP_DOMAINS,
	}),
}));

beforeEach(() => {
	vi.stubEnv("NEXT_PUBLIC_IS_CAP", "false");
	vi.stubEnv("SAML_ORGANIZATION_ID", undefined);
	vi.stubEnv("CAP_ALLOWED_SIGNUP_DOMAINS", undefined);
	vi.stubEnv("CAP_BLOCKED_SIGNUP_DOMAINS", undefined);
	mocks.select.mockReset();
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

it("routes a configured work domain through SAML without looking up membership", async () => {
	vi.stubEnv("CAP_ALLOWED_SIGNUP_DOMAINS", "work.example");
	const orgId = Organisation.OrganisationId.make("workspace");
	await expect(
		samlAccountLoginMethod("person@work.example", orgId),
	).resolves.toBe("saml");
	expect(mocks.select).not.toHaveBeenCalled();
});

it.each([
	{ member: true, invitedAccount: true, expected: "saml" },
	{ member: false, invitedAccount: true, expected: "email" },
	{ member: false, invitedAccount: false, expected: null },
])(
	"routes by workspace membership before invited viewer access: %j",
	async ({ member, invitedAccount, expected }) => {
		const email = "person@example.com";
		const orgId = Organisation.OrganisationId.make("workspace");
		const from = vi.fn((table: unknown) => {
			const query = {
				innerJoin: vi.fn().mockReturnThis(),
				where: () => ({
					limit: () => {
						if (table === users && member) return [{ email }];
						if (table === videoViewerGrants && invitedAccount)
							return [{ email, inviteEmail: email }];
						return [];
					},
				}),
			};
			return query;
		});
		mocks.select.mockReturnValue({ from });
		await expect(samlAccountLoginMethod(email, orgId)).resolves.toBe(expected);
		if (member) expect(from).not.toHaveBeenCalledWith(videoViewerGrants);
	},
);

it("maps exact signed group values to admin, with a member fallback", () => {
	const mapping = parseSamlGroupMapping({
		attribute: " groups ",
		adminGroups: ["Fresh Cap Admins", "Fresh Cap Admins"],
	});
	expect(mapping).toEqual({
		attribute: "groups",
		adminGroups: ["Fresh Cap Admins"],
	});
	if (!mapping) throw new Error("Missing group mapping");
	expect(
		resolveSamlMemberRole(mapping, ["Employees", "Fresh Cap Admins"]),
	).toBe("admin");
	expect(resolveSamlMemberRole(mapping, "Fresh Cap Admins")).toBe("admin");
	expect(resolveSamlMemberRole(mapping, "Employees,Fresh Cap Admins")).toBe(
		"member",
	);
	expect(resolveSamlMemberRole(mapping, "Fresh Cap Admins Extended")).toBe(
		"member",
	);
	expect(resolveSamlMemberRole(mapping, undefined)).toBe("member");
	expect(
		parseSamlGroupMapping({ attribute: "", adminGroups: ["Fresh Cap Admins"] }),
	).toBeNull();
});
