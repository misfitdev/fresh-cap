"use server";

import { normalizeSignInEmail } from "@cap/database/auth/domain-utils";
import {
	samlAccountLoginMethod,
	samlConfiguration,
} from "@cap/database/auth/saml-login";
import { isRateLimited, RATE_LIMIT_IDS } from "@/lib/rate-limit";

export async function resolveSamlLogin(emailInput: string) {
	const email = normalizeSignInEmail(emailInput);
	if (!email) return "invalid";
	if (await isRateLimited(RATE_LIMIT_IDS.AUTH_SSO_START)) return "limited";

	const configuration = await samlConfiguration();
	if (!configuration) return null;

	return samlAccountLoginMethod(email, configuration.organizationId);
}
