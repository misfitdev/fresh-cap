import { getCurrentUser } from "@cap/database/auth/session";
import type { Metadata } from "next";
import {
	activeSlackNotificationTestExpiry,
	slackNotificationSettings,
} from "@/lib/slack/notification-links";
import { NotificationsSettings } from "./NotificationsSettings";
import { SlackNotifications } from "./SlackNotifications";

export const metadata: Metadata = {
	title: "Notification Settings — Fresh Cap",
};

export default async function NotificationsSettingsPage() {
	const user = await getCurrentUser();
	const slack = user?.activeOrganizationId
		? await slackNotificationSettings({
				userId: user.id,
				organizationId: user.activeOrganizationId,
			})
		: null;
	return (
		<div className="mx-auto flex w-full max-w-4xl flex-col gap-10">
			<NotificationsSettings />
			{slack && (
				<SlackNotifications
					key={user?.activeOrganizationId}
					installations={slack.installations}
					testExpiresAt={activeSlackNotificationTestExpiry(
						user?.preferences?.slackNotificationTest,
						slack.linkedAccount,
					)}
				/>
			)}
		</div>
	);
}
