"use server";

import { db } from "@cap/database";
import { getCurrentUser } from "@cap/database/auth/session";
import { hashPassword } from "@cap/database/crypto";
import { videoGates } from "@cap/database/fresh-schema";
import {
	type VideoGateChange,
	writeVideoGates,
} from "@cap/database/fresh-video-gates";
import { nanoId } from "@cap/database/helpers";
import {
	organizationMembers,
	organizations,
	sharedVideos,
	spaces,
	spaceVideos,
	videos,
} from "@cap/database/schema";
import type { Organisation, Space, Video } from "@cap/web-domain";
import { and, eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { getSpaceAccess } from "@/actions/organization/space-authorization";
import {
	type LinkAccessChoice,
	linkAccessSettingsPatch,
	resolveLinkAccessWrite,
} from "@/lib/link-access";

interface ShareCapParams {
	capId: Video.VideoId;
	spaceIds: Space.SpaceIdOrOrganisationId[];
	public?: boolean;
	linkAccess?: LinkAccessChoice;
	keepExisting?: boolean;
	requireEmail?: boolean;
	password?: string | null;
}

export async function shareCap({
	capId,
	spaceIds,
	public: isPublic,
	linkAccess,
	requireEmail,
	password,
	keepExisting = false,
}: ShareCapParams) {
	try {
		const user = await getCurrentUser();
		if (!user) {
			return { success: false, error: "Unauthorized" };
		}

		const [cap] = await db().select().from(videos).where(eq(videos.id, capId));
		if (!cap || cap.ownerId !== user.id) {
			return { success: false, error: "Unauthorized" };
		}

		if (typeof password === "string" && !password.trim())
			return { success: false, error: "Enter a password" };
		const passwordPatch =
			password === undefined
				? {}
				: { password: password === null ? null : await hashPassword(password) };

		if (linkAccess === "anyone") {
			const [organization] = await db()
				.select({ settings: organizations.settings })
				.from(organizations)
				.where(eq(organizations.id, cap.orgId));
			if (organization?.settings?.allowPublicLinkOverride !== true) {
				return {
					success: false,
					error:
						"Your organization doesn't allow opening individual links to anyone",
				};
			}
		}

		const userOrganizations = await db()
			.select({
				organizationId: organizationMembers.organizationId,
			})
			.from(organizationMembers)
			.where(eq(organizationMembers.userId, user.id));

		const userOrganizationIds = userOrganizations.map(
			(org) => org.organizationId,
		);

		const directOrgIds = await db()
			.select()
			.from(organizations)
			.where(
				and(
					inArray(organizations.id, spaceIds as Organisation.OrganisationId[]),
					inArray(organizations.id, userOrganizationIds),
				),
			)
			.then((orgs) => orgs.map((org) => org.id));

		const spacesData = await db()
			.select()
			.from(spaces)
			.where(
				and(
					inArray(spaces.id, spaceIds),
					inArray(spaces.organizationId, userOrganizationIds),
				),
			);

		const currentSpaceVideos = await db()
			.select()
			.from(spaceVideos)
			.where(eq(spaceVideos.videoId, capId));
		const existingSpaceIds = new Set(currentSpaceVideos.map((s) => s.spaceId));

		for (const space of spacesData) {
			if (space.privacy === "Public" || existingSpaceIds.has(space.id))
				continue;
			const access = await getSpaceAccess(user.id, space.id);
			if (!access || (!access.canManage && !access.spaceRole)) {
				return { success: false, error: "Unauthorized" };
			}
		}

		const organizationIds = directOrgIds;

		const currentSharedOrganizations = await db()
			.select()
			.from(sharedVideos)
			.where(eq(sharedVideos.videoId, capId));

		const orgIdsToRemove = keepExisting
			? []
			: currentSharedOrganizations
					.filter((s) => !organizationIds.includes(s.organizationId))
					.map((s) => s.organizationId);
		if (orgIdsToRemove.length > 0) {
			await db()
				.delete(sharedVideos)
				.where(
					and(
						eq(sharedVideos.videoId, capId),
						inArray(sharedVideos.organizationId, orgIdsToRemove),
					),
				);
		}

		const existingOrgIds = new Set(
			currentSharedOrganizations.map((s) => s.organizationId),
		);
		const newOrgEntries = organizationIds
			.filter((id) => !existingOrgIds.has(id))
			.map((organizationId) => ({
				id: nanoId(),
				videoId: capId,
				organizationId,
				sharedByUserId: user.id,
			}));
		if (newOrgEntries.length > 0) {
			await db().insert(sharedVideos).values(newOrgEntries);
		}

		const spacesIds = spacesData.map((space) => space.id);

		const spaceIdsToRemove = keepExisting
			? []
			: currentSpaceVideos
					.filter((s) => !spacesIds.includes(s.spaceId))
					.map((s) => s.spaceId);
		if (spaceIdsToRemove.length > 0) {
			await db()
				.delete(spaceVideos)
				.where(
					and(
						eq(spaceVideos.videoId, capId),
						inArray(spaceVideos.spaceId, spaceIdsToRemove),
					),
				);
		}

		const newSpaceEntries = spacesIds
			.filter((id) => !existingSpaceIds.has(id))
			.map((spaceId) => ({
				id: nanoId(),
				videoId: capId,
				spaceId,
				addedById: user.id,
			}));
		if (newSpaceEntries.length > 0) {
			await db().insert(spaceVideos).values(newSpaceEntries);
		}

		const nextLinkAccess = resolveLinkAccessWrite(isPublic, linkAccess);
		const linkAccessPatch =
			nextLinkAccess === undefined
				? {}
				: { settings: linkAccessSettingsPatch(nextLinkAccess) };

		const [gate] = await db()
			.select({ emailGateVersion: videoGates.emailGateVersion })
			.from(videoGates)
			.where(eq(videoGates.videoId, capId));
		const emailGated = Boolean(gate?.emailGateVersion);
		const gateChange: VideoGateChange = {
			rotateLink:
				(typeof isPublic === "boolean" && isPublic !== cap.public) ||
				nextLinkAccess !== undefined ||
				password !== undefined ||
				(typeof requireEmail === "boolean" && requireEmail !== emailGated),
			email:
				requireEmail === false
					? "disable"
					: requireEmail === true
						? "ensure"
						: isPublic === false && cap.public && emailGated
							? "rotate"
							: undefined,
		};
		const videoPatch = {
			...(typeof isPublic === "boolean" ? { public: isPublic } : {}),
			...linkAccessPatch,
			...passwordPatch,
		};

		if (
			typeof isPublic === "boolean" ||
			nextLinkAccess !== undefined ||
			typeof requireEmail === "boolean" ||
			password !== undefined
		) {
			await db().transaction(async (tx) => {
				if (Object.keys(videoPatch).length > 0)
					await tx.update(videos).set(videoPatch).where(eq(videos.id, capId));
				await writeVideoGates(tx, capId, gateChange);
			});
		}

		revalidatePath("/dashboard/caps");
		revalidatePath(`/dashboard/caps/${capId}`);
		revalidatePath(`/s/${capId}`);
		return { success: true };
	} catch (error) {
		console.error("Error sharing cap:", error);
		return { success: false, error: "Failed to update sharing settings" };
	}
}
