import { Hono } from "hono";
import { developerCreditBillingEnabled } from "@/lib/developer-credit-billing-policy";
import {
	MICRO_CREDITS_PER_DOLLAR,
	SPEECH_DOLLARS_PER_HOUR,
	UPLOAD_ADMISSION_DAYS,
} from "@/lib/developer-pricing";
import { getSpeechUsage } from "@/lib/developer-transcript-usage";
import { deliveryJson, getDeliveredUsage } from "@/lib/infra-delivery";
import {
	INFRA_DELIVERY_DOLLARS_PER_1000_MINUTES,
	INFRA_STORAGE_DOLLARS_PER_1000_MINUTES_PER_MONTH,
} from "@/lib/infra-pricing";
import {
	getInfraBilling,
	infraBillingJson,
	infraStorageJson,
} from "@/lib/infra-standing";
import { creditDollars } from "@/lib/infra-usage";
import { withDeveloperSecretAuth } from "../../../utils";

export const app = new Hono<{
	Variables: {
		developerAppId: string;
		developerKeyType: "secret";
	};
}>().use(withDeveloperSecretAuth);

app.get("/", async (c) => {
	const appId = c.get("developerAppId");
	const billed = developerCreditBillingEnabled();

	const [billing, credit, delivered] = await Promise.all([
		getInfraBilling(appId),
		getSpeechUsage(appId),
		getDeliveredUsage(appId).catch((error) => {
			console.error("[developer-usage] Delivery usage unavailable", error);
			return null;
		}),
	]);
	const { stored, storage } = billing;

	const { balanceMicroCredits, ...speech } = credit;
	const { standing, upload } = infraBillingJson(billing);

	return c.json({
		data: {
			appId,
			balanceMicroCredits,
			balanceDollars: creditDollars(balanceMicroCredits),
			totalVideos: stored.videoCount,
			uploadingVideos: storage.uploadingVideos,
			totalDurationMinutes: stored.totalMinutes,
			standing,
			upload,
			storage: {
				...infraStorageJson(storage),
				storedMonthlyMicroCredits: billed
					? Math.round(stored.monthlyMicroCredits)
					: 0,
			},
			...speech,
			delivery: deliveryJson(delivered),
			rates: {
				microCreditsPerDollar: MICRO_CREDITS_PER_DOLLAR,
				storageDollarsPer1000MinutesPerMonth: billed
					? INFRA_STORAGE_DOLLARS_PER_1000_MINUTES_PER_MONTH
					: { "1080p": 0, "1440p": 0, "2160p": 0 },
				deliveryDollarsPer1000Minutes: billed
					? INFRA_DELIVERY_DOLLARS_PER_1000_MINUTES
					: 0,
				speechDollarsPerHour: billed ? SPEECH_DOLLARS_PER_HOUR : 0,
				uploadAdmissionDays: billed ? UPLOAD_ADMISSION_DAYS : 0,
			},
		},
	});
});
