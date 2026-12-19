import { db } from "@cap/database";
import { videoGates, videoViewerEmails } from "@cap/database/fresh-schema";
import {
	organizations,
	spaceMembers,
	spaces,
	spaceVideos,
	videos,
} from "@cap/database/schema";
import type { Organisation, User, Video } from "@cap/web-domain";
import { and, eq, isNull, or } from "drizzle-orm";
import { getOrganizationAccess } from "@/actions/organization/authorization";
import { canManageOrganizationSettings } from "@/lib/permissions/roles";

export function videoViewerEmailScope(
	videoId: Video.VideoId,
	orgId: Organisation.OrganisationId,
) {
	return and(
		eq(videoViewerEmails.videoId, videoId),
		eq(videoViewerEmails.orgId, orgId),
	);
}

export async function getVideoViewerEmailAccess(
	userId: User.UserId,
	videoId: Video.VideoId,
) {
	const [video] = await db()
		.select({
			orgId: videos.orgId,
			ownerId: videos.ownerId,
			emailGateVersion: videoGates.emailGateVersion,
		})
		.from(videos)
		.innerJoin(organizations, eq(organizations.id, videos.orgId))
		.leftJoin(videoGates, eq(videoGates.videoId, videos.id))
		.where(
			and(
				eq(videos.id, videoId),
				isNull(videos.archivedAt),
				isNull(organizations.tombstoneAt),
			),
		)
		.limit(1);
	if (!video) return null;
	if (video.ownerId === userId) return video;

	const access = await getOrganizationAccess(userId, video.orgId);
	if (!access) return null;
	if (canManageOrganizationSettings(access.role)) return video;

	const [managedSpace] = await db()
		.select({ id: spaces.id })
		.from(spaceVideos)
		.innerJoin(spaces, eq(spaces.id, spaceVideos.spaceId))
		.leftJoin(
			spaceMembers,
			and(eq(spaceMembers.spaceId, spaces.id), eq(spaceMembers.userId, userId)),
		)
		.where(
			and(
				eq(spaceVideos.videoId, videoId),
				eq(spaces.organizationId, video.orgId),
				or(eq(spaces.createdById, userId), eq(spaceMembers.role, "admin")),
			),
		)
		.limit(1);

	return managedSpace ? video : null;
}
