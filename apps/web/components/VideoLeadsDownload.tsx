"use client";

import { Button } from "@cap/ui";
import type { Video } from "@cap/web-domain";
import { useQuery } from "@tanstack/react-query";
import { canDownloadVideoViewerEmails } from "@/actions/videos/viewer-emails";

export function VideoLeadsDownload({
	videoId,
	enabled,
}: {
	videoId: Video.VideoId;
	enabled: boolean;
}) {
	const { data } = useQuery({
		queryKey: ["video-viewer-emails-export", videoId],
		queryFn: () => canDownloadVideoViewerEmails(videoId),
		enabled,
	});
	if (!enabled || !data) return null;

	return (
		<Button
			href={`/api/video/viewer-emails?${new URLSearchParams({ videoId })}`}
			size="sm"
			variant="gray"
		>
			Download leads CSV
		</Button>
	);
}
