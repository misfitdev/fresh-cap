"use server";

import { db } from "@cap/database";
import { getCurrentUser } from "@cap/database/auth/session";
import { videoViewerEmails } from "@cap/database/fresh-schema";
import type { Video } from "@cap/web-domain";
import {
	getVideoViewerEmailAccess,
	videoViewerEmailScope,
} from "@/lib/video-viewer-email-access";

export async function canDownloadVideoViewerEmails(videoId: Video.VideoId) {
	const user = await getCurrentUser();
	if (!user) return false;

	const access = await getVideoViewerEmailAccess(user.id, videoId);
	if (!access) return false;
	if (access.emailGateVersion) return true;

	const [lead] = await db()
		.select({ id: videoViewerEmails.id })
		.from(videoViewerEmails)
		.where(videoViewerEmailScope(videoId, access.orgId))
		.limit(1);
	return Boolean(lead);
}
