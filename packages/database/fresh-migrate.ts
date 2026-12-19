import path from "node:path";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/mysql2/migrator";
import { db } from "./index.ts";

const LEGACY_CUTOVER = "legacy_upstream_columns";

async function legacyColumnExists(table: string, column: string) {
	const [rows] = (await db().execute(sql`
		SELECT 1 FROM information_schema.columns
		WHERE table_schema = DATABASE() AND table_name = ${table} AND column_name = ${column}
		LIMIT 1
	`)) as unknown as [unknown[]];
	return rows.length > 0;
}

async function legacyTableExists(table: string) {
	const [rows] = (await db().execute(sql`
		SELECT 1 FROM information_schema.tables
		WHERE table_schema = DATABASE() AND table_name = ${table}
		LIMIT 1
	`)) as unknown as [unknown[]];
	return rows.length > 0;
}

// Fresh-branch databases created before the fork had its own migration stream
// hold fork data in upstream tables. Copied once; the legacy columns stay until
// a follow-up drop so pods still on the previous build keep working.
async function copyLegacyUpstreamColumns() {
	const [done] = (await db().execute(
		sql`SELECT 1 FROM fresh_cutovers WHERE name = ${LEGACY_CUTOVER}`,
	)) as unknown as [unknown[]];
	if (done.length > 0) return;

	const hasEmailGate = await legacyColumnExists("videos", "emailGateVersion");
	const hasLinkGate = await legacyColumnExists("videos", "linkGateVersion");
	const hasSamlRole = await legacyColumnExists(
		"organization_members",
		"roleBeforeSaml",
	);
	const hasSlackClaim = await legacyColumnExists(
		"notifications",
		"slackClaimedAt",
	);
	const hasViewerEmails = await legacyTableExists("video_viewer_emails");
	const hasSlackLinks = await legacyTableExists("slack_notification_links");

	await db().transaction(async (tx) => {
		if (hasEmailGate || hasLinkGate) {
			const emailGate = hasEmailGate
				? sql.raw("`emailGateVersion`")
				: sql`NULL`;
			const linkGate = hasLinkGate ? sql.raw("`linkGateVersion`") : sql`NULL`;
			await tx.execute(sql`
				INSERT IGNORE INTO fresh_video_gates (videoId, emailGateVersion, linkGateVersion)
				SELECT id, ${emailGate}, ${linkGate} FROM videos
				WHERE ${emailGate} IS NOT NULL OR ${linkGate} IS NOT NULL
			`);
		}
		if (hasSamlRole) {
			await tx.execute(sql`
				INSERT IGNORE INTO fresh_member_saml_roles (memberId, roleBeforeSaml)
				SELECT id, roleBeforeSaml FROM organization_members
				WHERE roleBeforeSaml IS NOT NULL
			`);
		}
		if (hasSlackClaim) {
			await tx.execute(sql`
				INSERT IGNORE INTO fresh_slack_claims (notificationId, claimedAt)
				SELECT id, slackClaimedAt FROM notifications
				WHERE slackClaimedAt IS NOT NULL
			`);
		}
		if (hasViewerEmails) {
			await tx.execute(sql`
				INSERT IGNORE INTO fresh_video_viewer_emails
					(id, videoId, orgId, videoTitle, email, firstUnlockedAt, syncedAt)
				SELECT id, videoId, orgId, videoTitle, email, firstUnlockedAt, syncedAt
				FROM video_viewer_emails
			`);
		}
		if (hasSlackLinks) {
			await tx.execute(sql`
				INSERT IGNORE INTO fresh_slack_notification_links
					(id, userId, organizationId, installationId, slackUserId,
					 linkCodeHash, linkCodeExpiresAt, linkedAt)
				SELECT id, userId, organizationId, installationId, slackUserId,
					linkCodeHash, linkCodeExpiresAt, linkedAt
				FROM slack_notification_links
			`);
		}
		await tx.execute(
			sql`INSERT INTO fresh_cutovers (name) VALUES (${LEGACY_CUTOVER})`,
		);
	});
}

export async function migrateFreshDb() {
	await migrate(db(), {
		migrationsFolder: path.join(process.cwd(), "/fresh-migrations"),
		migrationsTable: "__fresh_migrations",
	});
	await copyLegacyUpstreamColumns();
}
