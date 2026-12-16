CREATE TABLE `slack_notification_links` (
	`id` varchar(15) NOT NULL,
	`userId` varchar(15) NOT NULL,
	`organizationId` varchar(15) NOT NULL,
	`installationId` varchar(15) NOT NULL,
	`slackUserId` varchar(64),
	`linkCodeHash` varchar(64),
	`linkCodeExpiresAt` timestamp,
	`linkedAt` timestamp,
	CONSTRAINT `slack_notification_links_id` PRIMARY KEY(`id`),
	CONSTRAINT `slack_link_user_org_idx` UNIQUE(`userId`,`organizationId`),
	CONSTRAINT `slack_link_installation_user_idx` UNIQUE(`installationId`,`slackUserId`),
	CONSTRAINT `slack_link_code_idx` UNIQUE(`linkCodeHash`)
);
--> statement-breakpoint
ALTER TABLE `notifications` ADD `slackClaimedAt` timestamp;--> statement-breakpoint
ALTER TABLE `organization_members` ADD `roleBeforeSaml` varchar(255);