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

beforeEach(() => {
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
	mocks.selection.mockResolvedValue([
		{
			...workspace,
			configured: 1,
			metadata: {
				freshCapScim: { domains: "example.com", tokenHash: "a".repeat(64) },
			},
		},
	]);
	expect(
		await saveDirectScimSettings(organizationId, {}, form()),
	).toHaveProperty("error");
	expect(mocks.write).not.toHaveBeenCalled();
	expect(
		await saveDirectScimSettings(organizationId, {}, form("rotate")),
	).toHaveProperty("token");
});
