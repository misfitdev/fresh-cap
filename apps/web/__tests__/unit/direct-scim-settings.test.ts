import { createHash } from "node:crypto";
import { Organisation } from "@cap/web-domain";
import type { SQL } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { beforeEach, expect, it, vi } from "vitest";
import { saveDirectScimSettings } from "@/actions/organization/direct-scim";

const mocks = vi.hoisted(() => ({
	user: vi.fn(),
	selection: vi.fn(),
	write: vi.fn(),
	revalidate: vi.fn(),
}));

vi.mock("@cap/database/auth/session", () => ({ getCurrentUser: mocks.user }));
vi.mock("@cap/env", () => ({
	buildEnv: { NEXT_PUBLIC_IS_CAP: "false" },
	serverEnv: () => ({}),
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("@cap/database", () => ({
	db: () => ({
		transaction: (
			work: (tx: {
				select: () => unknown;
				update: () => unknown;
			}) => Promise<unknown>,
		) =>
			work({
				select: () => ({
					from: () => ({
						where: () => ({
							orderBy: () => ({ limit: () => ({ for: mocks.selection }) }),
						}),
					}),
				}),
				update: () => ({
					set: (values: { metadata: SQL }) => ({
						where: () => mocks.write(values.metadata),
					}),
				}),
			}),
	}),
}));

const organizationId = Organisation.OrganisationId.make("test-workspace");
const workspace = {
	id: organizationId,
	ownerId: "owner",
	metadata: null,
	configured: 0,
};
const configuredWorkspace = {
	...workspace,
	configured: 1,
	metadata: {
		freshCapScim: { domains: "saved.example", tokenHash: "a".repeat(64) },
	},
};

beforeEach(() => {
	mocks.write.mockClear();
	mocks.revalidate.mockClear();
	mocks.user.mockResolvedValue({
		id: "owner",
		activeOrganizationId: organizationId,
	});
	mocks.selection.mockResolvedValue([workspace]);
});

function form(intent = "generate") {
	const data = new FormData();
	data.set("domains", "Example.com");
	data.set("intent", intent);
	return data;
}

it("returns the generated token once and stores its hash and domains", async () => {
	const result = await saveDirectScimSettings(organizationId, {}, form());
	expect(result.token).toMatch(/^[\w-]{43}$/);
	const tokenHash = createHash("sha256")
		.update(`Bearer ${result.token}`)
		.digest("hex");
	const query = new MySqlDialect().sqlToQuery(mocks.write.mock.calls[0]?.[0]);
	expect(query.params).toEqual([
		JSON.stringify({ domains: "example.com", tokenHash }),
	]);
	expect(mocks.revalidate).toHaveBeenCalledOnce();
});

it("does not issue tokens to other workspace members", async () => {
	mocks.user.mockResolvedValue({
		id: "member",
		activeOrganizationId: organizationId,
	});
	expect(
		await saveDirectScimSettings(organizationId, {}, form()),
	).toHaveProperty("error");
	expect(mocks.write).not.toHaveBeenCalled();
});

it("requires an explicit rotation before replacing a stored token", async () => {
	mocks.selection.mockResolvedValue([configuredWorkspace]);
	expect(
		await saveDirectScimSettings(organizationId, {}, form()),
	).toHaveProperty("error");
	expect(mocks.write).not.toHaveBeenCalled();
	expect(
		await saveDirectScimSettings(organizationId, {}, form("rotate")),
	).toHaveProperty("token");
});

it("saves domains without reading or changing the token hash", async () => {
	mocks.selection.mockResolvedValue([configuredWorkspace]);
	const result = await saveDirectScimSettings(
		organizationId,
		{},
		form("save-domains"),
	);
	expect(result).toEqual({ domainsSaved: true });
	const query = new MySqlDialect().sqlToQuery(mocks.write.mock.calls[0]?.[0]);
	expect(query.sql).toContain("'$.freshCapScim.domains'");
	expect(query.sql).not.toContain("tokenHash");
	expect(query.params).toEqual(["example.com"]);
	expect(mocks.revalidate).toHaveBeenCalledOnce();
});

it("rotates the token without saving unsaved domain edits", async () => {
	mocks.selection.mockResolvedValue([configuredWorkspace]);
	const data = form("rotate");
	data.delete("domains");
	const result = await saveDirectScimSettings(organizationId, {}, data);
	expect(result.token).toMatch(/^[\w-]{43}$/);
	const query = new MySqlDialect().sqlToQuery(mocks.write.mock.calls[0]?.[0]);
	expect(query.sql).toContain("'$.freshCapScim.tokenHash'");
	expect(query.sql).not.toContain("domains");
	expect(query.params).toEqual([
		createHash("sha256").update(`Bearer ${result.token}`).digest("hex"),
	]);
});
