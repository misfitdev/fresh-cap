import { sleep } from "workflow";
import { deliverSlackNotification } from "@/lib/slack/notification-delivery";

async function postDirectMessage(notificationId: string, linkId: string) {
	"use step";
	return deliverSlackNotification(notificationId, linkId);
}

export async function slackNotificationWorkflow(
	notificationId: string,
	linkId: string,
) {
	"use workflow";

	for (let attempt = 0; attempt < 3; attempt++) {
		const status = await postDirectMessage(notificationId, linkId);
		if (status !== "rate_limited" || attempt === 2) return status;
		await sleep("1m");
	}
}
