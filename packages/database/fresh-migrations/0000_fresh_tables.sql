CREATE TABLE `fresh_cutovers` (
	`name` varchar(64) NOT NULL,
	`completedAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `fresh_cutovers_name` PRIMARY KEY(`name`)
);
--> statement-breakpoint
CREATE TABLE `fresh_member_saml_roles` (
	`memberId` varchar(15) NOT NULL,
	`roleBeforeSaml` varchar(255) NOT NULL,
	CONSTRAINT `fresh_member_saml_roles_memberId` PRIMARY KEY(`memberId`)
);
--> statement-breakpoint
CREATE TABLE `fresh_slack_claims` (
	`notificationId` varchar(15) NOT NULL,
	`claimedAt` timestamp NOT NULL,
	CONSTRAINT `fresh_slack_claims_notificationId` PRIMARY KEY(`notificationId`)
);
--> statement-breakpoint
CREATE TABLE `fresh_slack_notification_links` (
	`id` varchar(15) NOT NULL,
	`userId` varchar(15) NOT NULL,
	`organizationId` varchar(15) NOT NULL,
	`installationId` varchar(15) NOT NULL,
	`slackUserId` varchar(64),
	`linkCodeHash` varchar(64),
	`linkCodeExpiresAt` timestamp,
	`linkedAt` timestamp,
	CONSTRAINT `fresh_slack_notification_links_id` PRIMARY KEY(`id`),
	CONSTRAINT `fresh_slack_link_user_org_idx` UNIQUE(`userId`,`organizationId`),
	CONSTRAINT `fresh_slack_link_installation_user_idx` UNIQUE(`installationId`,`slackUserId`),
	CONSTRAINT `fresh_slack_link_code_idx` UNIQUE(`linkCodeHash`)
);
--> statement-breakpoint
CREATE TABLE `fresh_video_gates` (
	`videoId` varchar(15) NOT NULL,
	`emailGateVersion` varchar(15),
	`linkGateVersion` varchar(15),
	CONSTRAINT `fresh_video_gates_videoId` PRIMARY KEY(`videoId`)
);
--> statement-breakpoint
CREATE TABLE `fresh_video_viewer_emails` (
	`id` int AUTO_INCREMENT NOT NULL,
	`videoId` varchar(15),
	`orgId` varchar(15) NOT NULL,
	`videoTitle` varchar(255) NOT NULL,
	`email` varchar(254) NOT NULL,
	`firstUnlockedAt` timestamp NOT NULL DEFAULT (now()),
	`syncedAt` timestamp,
	CONSTRAINT `fresh_video_viewer_emails_id` PRIMARY KEY(`id`),
	CONSTRAINT `fresh_video_viewer_email_unique` UNIQUE(`videoId`,`email`)
);
--> statement-breakpoint
ALTER TABLE `fresh_member_saml_roles` ADD CONSTRAINT `fresh_member_saml_roles_memberId_organization_members_id_fk` FOREIGN KEY (`memberId`) REFERENCES `organization_members`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `fresh_slack_claims` ADD CONSTRAINT `fresh_slack_claims_notificationId_notifications_id_fk` FOREIGN KEY (`notificationId`) REFERENCES `notifications`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `fresh_video_gates` ADD CONSTRAINT `fresh_video_gates_videoId_videos_id_fk` FOREIGN KEY (`videoId`) REFERENCES `videos`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `fresh_video_viewer_emails` ADD CONSTRAINT `fresh_video_viewer_emails_videoId_videos_id_fk` FOREIGN KEY (`videoId`) REFERENCES `videos`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `fresh_video_viewer_email_pending` ON `fresh_video_viewer_emails` (`orgId`,`syncedAt`,`id`);