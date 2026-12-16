"use server";

import { getCurrentUser } from "@cap/database/auth/session";
import { revalidatePath } from "next/cache";
import {
	createSlackNotificationLink,
	unlinkSlackNotifications,
} from "@/lib/slack/notification-links";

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
