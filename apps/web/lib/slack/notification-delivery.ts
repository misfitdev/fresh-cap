import { db } from "@cap/database";
import { decrypt } from "@cap/database/crypto";
import {
	slackNotificationClaims,
	slackNotificationLinks,
} from "@cap/database/fresh-schema";
import {
	integrationInstallations,
	notifications,
	organizationMembers,
	organizations,
	users,
	videos,
} from "@cap/database/schema";
import { buildEnv, serverEnv } from "@cap/env";
import { and, eq, isNotNull, isNull, lte, or } from "drizzle-orm";
import { sendSlackNotification, slackSupportsNotifications } from "./client";

const events = {
	comment: {
		preference: "pauseComments",
		text: "Someone commented on your Cap.",
	},
	reply: {
		preference: "pauseReplies",
		text: "Someone replied to your comment.",
	},
	reaction: {
		preference: "pauseReactions",
		text: "Someone reacted to your Cap.",
	},
	view: {
		preference: "pauseViews",
		text: "A signed-in viewer watched your Cap.",
	},
	anon_view: {
		preference: "pauseAnonViews",
		text: "An anonymous viewer watched your Cap.",
	},
} as const;

async function notificationTarget(notificationId: string, linkId?: string) {
	if (buildEnv.NEXT_PUBLIC_IS_CAP === "true") return null;
	const [target] = await db()
		.select({
			type: notifications.type,
			data: notifications.data,
			recipientId: notifications.recipientId,
			linkId: slackNotificationLinks.id,
			slackUserId: slackNotificationLinks.slackUserId,
			encryptedCredentials: integrationInstallations.encryptedCredentials,
			metadata: integrationInstallations.metadata,
			preferences: users.preferences,
		})
		.from(notifications)
		.innerJoin(videos, eq(videos.id, notifications.videoId))
		.innerJoin(users, eq(users.id, notifications.recipientId))
		.innerJoin(organizations, eq(organizations.id, videos.orgId))
		.innerJoin(
			slackNotificationLinks,
			and(
				eq(slackNotificationLinks.userId, users.id),
				eq(slackNotificationLinks.organizationId, organizations.id),
			),
		)
		.innerJoin(
			integrationInstallations,
			and(
				eq(integrationInstallations.id, slackNotificationLinks.installationId),
				eq(integrationInstallations.organizationId, organizations.id),
				eq(integrationInstallations.provider, "slack"),
			),
		)
		.leftJoin(
			organizationMembers,
			and(
				eq(organizationMembers.userId, users.id),
				eq(organizationMembers.organizationId, organizations.id),
			),
		)
		.leftJoin(
			slackNotificationClaims,
			eq(slackNotificationClaims.notificationId, notifications.id),
		)
		.where(
			and(
				eq(notifications.id, notificationId),
				isNull(slackNotificationClaims.notificationId),
				isNull(videos.archivedAt),
				isNull(organizations.tombstoneAt),
				isNotNull(slackNotificationLinks.slackUserId),
				lte(slackNotificationLinks.linkedAt, notifications.createdAt),
				or(
					eq(organizations.ownerId, users.id),
					isNotNull(organizationMembers.id),
				),
				linkId ? eq(slackNotificationLinks.id, linkId) : undefined,
			),
		)
		.limit(1);

	if (!target?.slackUserId || !slackSupportsNotifications(target.metadata))
		return null;
	const event = events[target.type];
	if (!event || target.preferences?.notifications?.[event.preference])
		return null;
	const isTest =
		(target.type === "comment" || target.type === "reaction") &&
		target.data?.authorId === target.recipientId;
	return {
		...target,
		slackUserId: target.slackUserId,
		text: isTest ? `Test · ${event.text}` : event.text,
	};
}

export async function slackNotificationLinkId(
	notificationId: string,
	expectedLinkId?: string,
) {
	return (
		(await notificationTarget(notificationId, expectedLinkId))?.linkId ?? null
	);
}

async function slackNotificationToken(encryptedCredentials: string) {
	const credentials: unknown = JSON.parse(await decrypt(encryptedCredentials));
	return credentials &&
		typeof credentials === "object" &&
		"accessToken" in credentials &&
		typeof credentials.accessToken === "string"
		? credentials.accessToken
		: null;
}

export async function deliverSlackNotification(
	notificationId: string,
	linkId: string,
) {
	const target = await notificationTarget(notificationId, linkId);
	if (!target) return "skipped";
	const token = await slackNotificationToken(target.encryptedCredentials);
	if (!token) return "failed";
	const claim = new Date(Math.floor(Date.now() / 1000) * 1000);
	const [result] = await db()
		.insert(slackNotificationClaims)
		.ignore()
		.values({ notificationId, claimedAt: claim });
	if (result.affectedRows !== 1) return "skipped";

	const inbox = new URL(
		"/dashboard/settings/notifications",
		serverEnv().WEB_URL,
	);
	const { status } = await sendSlackNotification({
		token,
		userId: target.slackUserId,
		text: `${target.text} <${inbox}|Notification settings>`,
	});
	if (status === "rate_limited") {
		await db()
			.delete(slackNotificationClaims)
			.where(
				and(
					eq(slackNotificationClaims.notificationId, notificationId),
					eq(slackNotificationClaims.claimedAt, claim),
				),
			);
	}
	return status;
}
