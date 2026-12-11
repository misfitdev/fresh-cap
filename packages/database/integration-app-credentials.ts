import { serverEnv } from "@cap/env";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { decrypt } from "./crypto.ts";
import { db } from "./index.ts";
import { integrationInstallations, organizations } from "./schema.ts";

export const integrationAppProviders = {
	googleDrive: "google-drive-app",
	slack: "slack-app",
} as const;
export type IntegrationApp = keyof typeof integrationAppProviders;

const credentialsSchema = z.object({
	clientId: z.string().trim().min(1).max(512),
	clientSecret: z.string().trim().min(1).max(2048),
	signingSecret: z.string().trim().min(1).max(2048).optional(),
});
export type IntegrationAppCredentials = z.infer<typeof credentialsSchema>;

export function hasIntegrationEncryptionKey() {
	return /^(?:[0-9a-f]{32}){1,2}$/i.test(
		serverEnv().DATABASE_ENCRYPTION_KEY ?? "",
	);
}

export function integrationAppScope(app: IntegrationApp) {
	return and(
		eq(integrationInstallations.provider, integrationAppProviders[app]),
		eq(integrationInstallations.externalId, "self-hosted"),
	);
}

export function parseIntegrationAppCredentials(
	app: IntegrationApp,
	value: unknown,
) {
	const parsed = credentialsSchema.safeParse(value);
	if (!parsed.success || (app === "slack" && !parsed.data.signingSecret))
		return null;
	return parsed.data;
}

export function environmentIntegrationAppCredentials(app: IntegrationApp) {
	const env = serverEnv();
	const dedicatedDrive =
		env.GOOGLE_DRIVE_CLIENT_ID || env.GOOGLE_DRIVE_CLIENT_SECRET;
	return parseIntegrationAppCredentials(
		app,
		app === "slack"
			? {
					clientId: env.SLACK_CLIENT_ID,
					clientSecret: env.SLACK_CLIENT_SECRET,
					signingSecret: env.SLACK_SIGNING_SECRET,
				}
			: {
					clientId: dedicatedDrive
						? env.GOOGLE_DRIVE_CLIENT_ID
						: env.GOOGLE_CLIENT_ID,
					clientSecret: dedicatedDrive
						? env.GOOGLE_DRIVE_CLIENT_SECRET
						: env.GOOGLE_CLIENT_SECRET,
				},
	);
}

export async function decodeIntegrationAppCredentials(
	app: IntegrationApp,
	encrypted: string,
) {
	const credentials = parseIntegrationAppCredentials(
		app,
		JSON.parse(await decrypt(encrypted)),
	);
	if (!credentials)
		throw new Error("Stored OAuth app credentials are invalid.");
	return credentials;
}

export async function getIntegrationAppCredentials(app: IntegrationApp) {
	if (
		process.env.NEXT_PUBLIC_IS_CAP !== "true" &&
		hasIntegrationEncryptionKey()
	) {
		const [saved] = await db()
			.select({ encrypted: integrationInstallations.encryptedCredentials })
			.from(integrationInstallations)
			.innerJoin(
				organizations,
				eq(organizations.id, integrationInstallations.organizationId),
			)
			.where(and(integrationAppScope(app), isNull(organizations.tombstoneAt)))
			.limit(1);
		if (saved) return decodeIntegrationAppCredentials(app, saved.encrypted);
	}
	return environmentIntegrationAppCredentials(app);
}
