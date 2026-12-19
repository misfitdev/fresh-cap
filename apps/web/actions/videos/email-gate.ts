"use server";

import { db } from "@cap/database";
import { getCurrentUser } from "@cap/database/auth/session";
import { videoGates, videoViewerEmails } from "@cap/database/fresh-schema";
import {
	organizations,
	spaces,
	spaceVideos,
	videos,
} from "@cap/database/schema";
import {
	collectPasswordHashes,
	provideOptionalAuth,
	VideosPolicy,
	videoLinkProof,
} from "@cap/web-backend";
import { Video } from "@cap/web-domain";
import { and, eq, isNull, sql } from "drizzle-orm";
import { Effect, Option } from "effect";
import { z } from "zod";
import { isRateLimited, RATE_LIMIT_IDS } from "@/lib/rate-limit";
import { runPromise } from "@/lib/server";
import { setVideoEmailUnlock } from "@/lib/video-email-cookie";

export async function getVideoEmailGate(videoId: Video.VideoId) {
	const user = await getCurrentUser();
	if (!user) return null;
	const [row] = await db()
		.select({ enabled: videoGates.emailGateVersion })
		.from(videos)
		.leftJoin(videoGates, eq(videoGates.videoId, videos.id))
		.where(and(eq(videos.id, videoId), eq(videos.ownerId, user.id)));
	return row ? row.enabled !== null : null;
}

const emailSchema = z.string().trim().toLowerCase().max(254).email();

export async function unlockVideoWithEmail(
	videoId: Video.VideoId,
	email: string,
) {
	const parsed = emailSchema.safeParse(email);
	if (!parsed.success) return { error: "Enter a valid email address." };

	if (await isRateLimited(RATE_LIMIT_IDS.VIDEO_EMAIL_GATE))
		return { error: "Too many attempts. Try again in a few minutes." };

	const [row] = await db()
		.select({
			id: videos.id,
			ownerId: videos.ownerId,
			orgId: videos.orgId,
			name: videos.name,
			public: videos.public,
			password: videos.password,
			emailGateVersion: videoGates.emailGateVersion,
			linkGateVersion: videoGates.linkGateVersion,
		})
		.from(videos)
		.innerJoin(organizations, eq(videos.orgId, organizations.id))
		.leftJoin(videoGates, eq(videoGates.videoId, videos.id))
		.where(
			and(
				eq(videos.id, videoId),
				isNull(videos.archivedAt),
				isNull(organizations.tombstoneAt),
			),
		);
	if (!row?.emailGateVersion || !row.public)
		return { error: "This video is no longer available through this link." };

	const needsEmail = await runPromise(
		Effect.gen(function* () {
			const policy = yield* VideosPolicy;
			return yield* policy
				.canViewLoaded(row, Option.fromNullable(row.password))
				.pipe(
					Effect.as(false),
					Effect.catchTag("PolicyDenied", (error) =>
						Effect.succeed(
							error.reason === Video.VIDEO_EMAIL_REQUIRED ||
								error.reason === Video.VIDEO_EMAIL_OR_PASSWORD_REQUIRED,
						),
					),
					Effect.catchTag("VerifyVideoPasswordError", () =>
						Effect.succeed(false),
					),
				);
		}).pipe(provideOptionalAuth),
	);
	if (!needsEmail) return { error: "Refresh this page to continue." };

	const version = row.emailGateVersion;
	const saved = await db().transaction(async (tx) => {
		const [current] = await tx
			.select({ id: videos.id })
			.from(videos)
			.innerJoin(videoGates, eq(videoGates.videoId, videos.id))
			.where(
				and(
					eq(videos.id, videoId),
					eq(videos.public, true),
					eq(videoGates.emailGateVersion, version),
					row.linkGateVersion
						? eq(videoGates.linkGateVersion, row.linkGateVersion)
						: isNull(videoGates.linkGateVersion),
					isNull(videos.archivedAt),
				),
			)
			.for("update");
		if (!current) return false;
		await tx
			.insert(videoViewerEmails)
			.values({
				videoId,
				orgId: row.orgId,
				videoTitle: row.name,
				email: parsed.data,
			})
			.onDuplicateKeyUpdate({ set: { id: sql`${videoViewerEmails.id}` } });
		return true;
	});
	if (!saved)
		return { error: "Sharing changed. Refresh this page to continue." };

	const spacePasswords = await db()
		.select({ password: spaces.password })
		.from(spaceVideos)
		.innerJoin(spaces, eq(spaceVideos.spaceId, spaces.id))
		.where(eq(spaceVideos.videoId, videoId));
	await setVideoEmailUnlock(
		videoId,
		videoLinkProof(
			row,
			collectPasswordHashes({
				videoPassword: row.password,
				spacePasswords,
			}),
		),
	);
	return { success: true };
}
