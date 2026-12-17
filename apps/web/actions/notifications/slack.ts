"use server";

import { getCurrentUser } from "@cap/database/auth/session";
import { revalidatePath } from "next/cache";
import { consumeRollingBudget } from "@/lib/rate-limit";
import { deliverSlackTestNotification } from "@/lib/slack/notification-delivery";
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

export async function sendSlackTestNotification() {
	const owner = await currentLinkOwner();
	const budget = await consumeRollingBudget("slack-notification-test", {
		key: owner.userId,
		rule: { limit: 3, windowMs: 60_000 },
	});
	if (!budget.allowed) {
		return { success: false, message: "Wait a minute and try again." } as const;
	}
	const result = await deliverSlackTestNotification(owner);

	switch (result.status) {
		case "sent":
			return { success: true } as const;
		case "rate_limited":
			return {
				success: false,
				message: "Wait a minute and try again.",
			} as const;
		case "unlinked":
			return {
				success: false,
				message: "Connect your Slack account first.",
			} as const;
		case "failed":
			return {
				success: false,
				message:
					result.error === "messages_tab_disabled"
						? "Enable Messages Tab under App Home in the Slack app settings."
						: "Slack could not deliver the test DM.",
			} as const;
	}
}
