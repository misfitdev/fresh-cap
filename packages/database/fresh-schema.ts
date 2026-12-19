import type { Organisation, User, Video } from "@cap/web-domain";
import {
	index,
	int,
	mysqlTable,
	timestamp,
	uniqueIndex,
	varchar,
} from "drizzle-orm/mysql-core";
import { nanoIdLength } from "./helpers.ts";
import {
	notifications,
	type OrganisationMemberRole,
	organizationMembers,
	videos,
} from "./schema.ts";

const nanoIdColumn = (name: string) => varchar(name, { length: nanoIdLength });

export const cutovers = mysqlTable("fresh_cutovers", {
	name: varchar("name", { length: 64 }).notNull().primaryKey(),
	completedAt: timestamp("completedAt").notNull().defaultNow(),
});

export const videoGates = mysqlTable("fresh_video_gates", {
	videoId: nanoIdColumn("videoId")
		.notNull()
		.primaryKey()
		.$type<Video.VideoId>()
		.references(() => videos.id, { onDelete: "cascade" }),
	emailGateVersion: nanoIdColumn("emailGateVersion"),
	linkGateVersion: nanoIdColumn("linkGateVersion"),
});

export const memberSamlRoles = mysqlTable("fresh_member_saml_roles", {
	memberId: nanoIdColumn("memberId")
		.notNull()
		.primaryKey()
		.references(() => organizationMembers.id, { onDelete: "cascade" }),
	roleBeforeSaml: varchar("roleBeforeSaml", { length: 255 })
		.notNull()
		.$type<Exclude<OrganisationMemberRole, "owner">>(),
});

export const slackNotificationClaims = mysqlTable("fresh_slack_claims", {
	notificationId: nanoIdColumn("notificationId")
		.notNull()
		.primaryKey()
		.references(() => notifications.id, { onDelete: "cascade" }),
	claimedAt: timestamp("claimedAt").notNull(),
});

export const slackNotificationLinks = mysqlTable(
	"fresh_slack_notification_links",
	{
		id: nanoIdColumn("id").notNull().primaryKey(),
		userId: nanoIdColumn("userId").notNull().$type<User.UserId>(),
		organizationId: nanoIdColumn("organizationId")
			.notNull()
			.$type<Organisation.OrganisationId>(),
		installationId: nanoIdColumn("installationId").notNull(),
		slackUserId: varchar("slackUserId", { length: 64 }),
		linkCodeHash: varchar("linkCodeHash", { length: 64 }),
		linkCodeExpiresAt: timestamp("linkCodeExpiresAt"),
		linkedAt: timestamp("linkedAt"),
	},
	(table) => ({
		userOrganization: uniqueIndex("fresh_slack_link_user_org_idx").on(
			table.userId,
			table.organizationId,
		),
		slackIdentity: uniqueIndex("fresh_slack_link_installation_user_idx").on(
			table.installationId,
			table.slackUserId,
		),
		linkCode: uniqueIndex("fresh_slack_link_code_idx").on(table.linkCodeHash),
	}),
);

export const videoViewerEmails = mysqlTable(
	"fresh_video_viewer_emails",
	{
		id: int("id").autoincrement().primaryKey(),
		videoId: nanoIdColumn("videoId")
			.$type<Video.VideoId>()
			.references(() => videos.id, { onDelete: "set null" }),
		orgId: nanoIdColumn("orgId").notNull().$type<Organisation.OrganisationId>(),
		videoTitle: varchar("videoTitle", { length: 255 }).notNull(),
		email: varchar("email", { length: 254 }).notNull(),
		firstUnlockedAt: timestamp("firstUnlockedAt").notNull().defaultNow(),
		syncedAt: timestamp("syncedAt"),
	},
	(table) => ({
		videoEmailUnique: uniqueIndex("fresh_video_viewer_email_unique").on(
			table.videoId,
			table.email,
		),
		pending: index("fresh_video_viewer_email_pending").on(
			table.orgId,
			table.syncedAt,
			table.id,
		),
	}),
);
