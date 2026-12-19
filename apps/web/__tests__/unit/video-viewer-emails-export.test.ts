import { videoViewerEmails } from "@cap/database/fresh-schema";
import { spaceMembers, spaces, spaceVideos } from "@cap/database/schema";
import { Organisation, User, Video } from "@cap/web-domain";
import type { HttpApi } from "@effect/platform";
import { and, eq, or } from "drizzle-orm";
import type { Layer as EffectLayer } from "effect";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	getCurrentUser: vi.fn(),
	getOrganizationAccess: vi.fn(),
	video: vi.fn(),
	space: vi.fn(),
	spaceWhere: vi.fn(),
	leadsWhere: vi.fn(),
}));

vi.mock("@cap/database/auth/session", () => ({
	getCurrentUser: mocks.getCurrentUser,
}));
vi.mock("@/actions/organization/authorization", () => ({
	getOrganizationAccess: mocks.getOrganizationAccess,
}));
vi.mock("@cap/database", async () => {
	const { spaceVideos, videos } = await import("@cap/database/schema");
	return {
		db: () => ({
			select: () => ({
				from: (table: unknown) => {
					if (table === videos)
						return {
							innerJoin: () => ({
								leftJoin: () => ({ where: () => ({ limit: mocks.video }) }),
							}),
						};
					if (table === spaceVideos)
						return {
							innerJoin: () => ({
								leftJoin: () => ({ where: mocks.spaceWhere }),
							}),
						};
					return { where: mocks.leadsWhere };
				},
			}),
		}),
	};
});
vi.mock("@/lib/server", async () => {
	const { HttpApiBuilder, HttpServer } = await import("@effect/platform");
	const { Layer } = await import("effect");
	return {
		apiToHandler: (api: EffectLayer.Layer<HttpApi.Api>) =>
			HttpApiBuilder.toWebHandler(Layer.mergeAll(api, HttpServer.layerContext))
				.handler,
	};
});

const videoId = Video.VideoId.make("fixture-video");
const orgId = Organisation.OrganisationId.make("video-workspace");
const userId = User.UserId.make("workspace-user");

const download = async () => {
	const { GET } = await import("@/app/api/video/viewer-emails/route");
	return GET(
		new Request(`https://localhost/api/video/viewer-emails?videoId=${videoId}`),
	);
};

beforeEach(() => {
	vi.resetAllMocks();
	mocks.getCurrentUser.mockResolvedValue({
		id: userId,
		activeOrganizationId: "another-workspace",
	});
	mocks.video.mockResolvedValue([
		{ ownerId: "video-owner", orgId, emailGateVersion: "gate" },
	]);
	mocks.spaceWhere.mockReturnValue({ limit: mocks.space });
	mocks.space.mockResolvedValue([]);
	mocks.leadsWhere.mockReturnValue({
		orderBy: async () => [
			{
				email: "viewer@example.com",
				video: ' ="Company, Inc."\nDemo',
				firstUnlockedAt: new Date("2026-12-15T10:00:00Z"),
			},
		],
	});
});

it("rejects signed-out viewers", async () => {
	mocks.getCurrentUser.mockResolvedValue(null);
	expect((await download()).status).toBe(401);
	expect(mocks.leadsWhere).not.toHaveBeenCalled();
});

it.each([null, { role: "member" }])(
	"rejects access with %j and no administered space",
	async (access) => {
		mocks.getOrganizationAccess.mockResolvedValue(access);
		expect((await download()).status).toBe(403);
		expect(mocks.leadsWhere).not.toHaveBeenCalled();
	},
);

it.each(["owner", "admin"])(
	"downloads only the requested video's leads as workspace %s",
	async (role) => {
		mocks.getOrganizationAccess.mockResolvedValue({ role });
		const response = await download();
		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Disposition")).toBe(
			'attachment; filename="cap-video-leads.csv"',
		);
		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
		expect(await response.text()).toBe(
			`Email,Video,First unlocked (UTC)\r\n"viewer@example.com","' =""Company, Inc.""\nDemo","2026-12-15T10:00:00.000Z"\r\n`,
		);
		expect(mocks.getOrganizationAccess).toHaveBeenCalledWith(userId, orgId);
		expect(mocks.leadsWhere).toHaveBeenCalledWith(
			and(
				eq(videoViewerEmails.videoId, videoId),
				eq(videoViewerEmails.orgId, orgId),
			),
		);
	},
);

it("allows the video owner", async () => {
	mocks.getCurrentUser.mockResolvedValue({ id: "video-owner" });
	expect((await download()).status).toBe(200);
	expect(mocks.getOrganizationAccess).not.toHaveBeenCalled();
});

it("allows administrators of a same-workspace space that contains the video", async () => {
	mocks.getOrganizationAccess.mockResolvedValue({ role: "member" });
	mocks.space.mockResolvedValue([{ id: "managed-space" }]);
	expect((await download()).status).toBe(200);
	expect(mocks.spaceWhere).toHaveBeenCalledWith(
		and(
			eq(spaceVideos.videoId, videoId),
			eq(spaces.organizationId, orgId),
			or(eq(spaces.createdById, userId), eq(spaceMembers.role, "admin")),
		),
	);
});
