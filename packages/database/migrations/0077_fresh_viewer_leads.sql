CREATE TABLE `video_viewer_emails` (
	`id` int AUTO_INCREMENT NOT NULL,
	`videoId` varchar(15),
	`orgId` varchar(15),
	`videoTitle` varchar(255) NOT NULL,
	`email` varchar(254) NOT NULL,
	`firstUnlockedAt` timestamp NOT NULL DEFAULT (now()),
	`syncedAt` timestamp,
	CONSTRAINT `video_viewer_emails_id` PRIMARY KEY(`id`),
	CONSTRAINT `video_viewer_email_unique` UNIQUE(`videoId`,`email`)
);
--> statement-breakpoint
ALTER TABLE `videos` ADD `emailGateVersion` varchar(15);--> statement-breakpoint
ALTER TABLE `videos` ADD `linkGateVersion` varchar(15);--> statement-breakpoint
ALTER TABLE `video_viewer_emails` ADD CONSTRAINT `video_viewer_emails_videoId_videos_id_fk` FOREIGN KEY (`videoId`) REFERENCES `videos`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `video_viewer_email_pending` ON `video_viewer_emails` (`orgId`,`syncedAt`,`id`);