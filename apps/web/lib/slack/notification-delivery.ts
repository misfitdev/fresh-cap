import { db } from "@cap/database";
import { decrypt } from "@cap/database/crypto";
import {
	integrationInstallations,
	notifications,
	organizationMembers,
	organizations,
	slackNotificationLinks,
	users,
	videos,
} from "@cap/database/schema";
import { buildEnv, serverEnv } from "@cap/env";
import { and, eq, isNotNull, isNull, lte, or } from "drizzle-orm";
import { sendSlackNotification, slackSupportsNotifications } from "./client";
import {
	getSlackNotificationDestination,
	type SlackNotificationLinkOwner,
} from "./notification-links";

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
		.where(
			and(
				eq(notifications.id, notificationId),
				isNull(notifications.slackClaimedAt),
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
	return { ...target, slackUserId: target.slackUserId, text: event.text };
}

export async function slackNotificationLinkId(notificationId: string) {
	return (await notificationTarget(notificationId))?.linkId ?? null;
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

export async function deliverSlackTestNotification(
	owner: SlackNotificationLinkOwner,
) {
	const destination = await getSlackNotificationDestination(owner);
	if (!destination) return { status: "unlinked" } as const;

	const token = await slackNotificationToken(destination.encryptedCredentials);
	if (!token) return { status: "failed", error: undefined } as const;

	return sendSlackNotification({
		token,
		userId: destination.slackUserId,
		text: "This is a test notification from Fresh Cap.",
	});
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
		.update(notifications)
		.set({ slackClaimedAt: claim })
		.where(
			and(
				eq(notifications.id, notificationId),
				isNull(notifications.slackClaimedAt),
			),
		);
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
			.update(notifications)
			.set({ slackClaimedAt: null })
			.where(
				and(
					eq(notifications.id, notificationId),
					eq(notifications.slackClaimedAt, claim),
				),
			);
	}
	return status;
}
