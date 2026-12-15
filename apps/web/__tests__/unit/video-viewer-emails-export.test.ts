import { Organisation } from "@cap/web-domain";
import type { HttpApi } from "@effect/platform";
import type { Layer as EffectLayer } from "effect";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	getCurrentUser: vi.fn(),
	getOrganizationAccess: vi.fn(),
	where: vi.fn(),
}));

vi.mock("@cap/database/auth/session", () => ({
	getCurrentUser: mocks.getCurrentUser,
}));
vi.mock("@/actions/organization/authorization", () => ({
	getOrganizationAccess: mocks.getOrganizationAccess,
}));
vi.mock("@cap/database", () => ({
	db: () => ({ select: () => ({ from: () => ({ where: mocks.where }) }) }),
}));
vi.mock("@/lib/server", async () => {
	const { HttpApiBuilder, HttpServer } = await import("@effect/platform");
	const { Layer } = await import("effect");
	return {
		apiToHandler: (api: EffectLayer.Layer<HttpApi.Api>) =>
			HttpApiBuilder.toWebHandler(Layer.mergeAll(api, HttpServer.layerContext))
				.handler,
	};
});

const download = async () => {
	const { GET } = await import(
		"@/app/api/settings/organization/viewer-emails/route"
	);
	return GET(
		new Request("https://localhost/api/settings/organization/viewer-emails"),
	);
};

beforeEach(() => {
	vi.resetAllMocks();
	mocks.getCurrentUser.mockResolvedValue({
		id: "workspace-user",
		activeOrganizationId: "current-workspace",
	});
});

it("rejects signed-out viewers", async () => {
	mocks.getCurrentUser.mockResolvedValue(null);
	expect((await download()).status).toBe(401);
	expect(mocks.where).not.toHaveBeenCalled();
});

it.each([null, { role: "member" }])(
	"rejects access with %j",
	async (access) => {
		mocks.getOrganizationAccess.mockResolvedValue(access);
		expect((await download()).status).toBe(403);
		expect(mocks.where).not.toHaveBeenCalled();
	},
);

it.each(["owner", "admin"])(
	"downloads the workspace CSV as %s",
	async (role) => {
		mocks.getOrganizationAccess.mockResolvedValue({ role });
		mocks.where.mockReturnValue({
			orderBy: async () => [
				{
					email: "viewer@example.com",
					video: ' ="Company, Inc."\nDemo',
					firstUnlockedAt: new Date("2026-12-15T10:00:00Z"),
				},
			],
		});

		const response = await download();
		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Disposition")).toBe(
			'attachment; filename="cap-video-leads.csv"',
		);
		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
		expect(await response.text()).toBe(
			`Email,Video,First unlocked (UTC)\r\n"viewer@example.com","' =""Company, Inc.""\nDemo","2026-12-15T10:00:00.000Z"\r\n`,
		);
		expect(mocks.getOrganizationAccess).toHaveBeenCalledWith(
			"workspace-user",
			"current-workspace",
		);
		const { videoViewerEmails } = await import("@cap/database/schema");
		const { eq } = await import("drizzle-orm");
		expect(mocks.where).toHaveBeenCalledWith(
			eq(
				videoViewerEmails.orgId,
				Organisation.OrganisationId.make("current-workspace"),
			),
		);
	},
);
