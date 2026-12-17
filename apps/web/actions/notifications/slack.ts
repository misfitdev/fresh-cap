"use server";

import { db } from "@cap/database";
import { getCurrentUser } from "@cap/database/auth/session";
import { users } from "@cap/database/schema";
import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import {
	createSlackNotificationLink,
	slackNotificationSettings,
	unlinkSlackNotifications,
} from "@/lib/slack/notification-links";
import { userPreferencesObject } from "@/lib/user-preferences-sql";

async function currentLinkOwner() {
	const user = await getCurrentUser();
	if (!user?.activeOrganizationId)
		throw new Error("Select an organization first.");
	return { userId: user.id, organizationId: user.activeOrganizationId };
}

export async function connectSlackNotifications(installationId: string) {
	return createSlackNotificationLink(await currentLinkOwner(), installationId);
}

export async function disconnectSlackNotifications() {
	await unlinkSlackNotifications(await currentLinkOwner());
	revalidatePath("/dashboard/settings/notifications");
}

export async function setSlackNotificationTest(enabled: boolean) {
	const owner = await currentLinkOwner();
	const account = (await slackNotificationSettings(owner))?.linkedAccount;
	if (!account)
		return {
			success: false,
			message: "Connect your Slack account first.",
		} as const;

	const slackNotificationTest = enabled
		? {
				linkId: account.id,
				linkedAt: account.linkedAt.getTime(),
				expiresAt: Date.now() + 10 * 60_000,
			}
		: null;
	await db()
		.update(users)
		.set({
			preferences: sql`JSON_MERGE_PATCH(${userPreferencesObject()}, CAST(${JSON.stringify({ slackNotificationTest })} AS JSON))`,
		})
		.where(
			and(
				eq(users.id, owner.userId),
				eq(users.activeOrganizationId, owner.organizationId),
			),
		);
	revalidatePath("/dashboard/settings/notifications");
	return { success: true } as const;
}
