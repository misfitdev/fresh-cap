import type { videos } from "@cap/database/schema";
import { Storage } from "@cap/web-backend";
import { Effect, Schedule } from "effect";
import {
	LoomImportStartError,
	startLoomImportWorkflow,
} from "@/lib/loom-import-start";
import { LoomMigrationError } from "@/lib/loom-migration-state";
import { runPromise } from "@/lib/server";
import {
	setVideoProcessingError,
	startVideoProcessingWorkflow,
	transitionVideoToProcessing,
	type VideoProcessingStartStatus,
} from "@/lib/video-processing";
import { decodeStorageVideo } from "@/lib/video-storage";

export const LOOM_FILE_SINGLE_UPLOAD_MAX_BYTES = 5 * 1024 ** 3;

export async function startLoomFileProcessingWorkflow({
	loomVideoId,
	...input
}: Pick<
	Parameters<typeof startVideoProcessingWorkflow>[0],
	| "videoId"
	| "userId"
	| "rawFileKey"
	| "bucketId"
	| "processingMessage"
	| "startFailureMessage"
> & {
	loomVideoId: string;
}): Promise<VideoProcessingStartStatus> {
	if (!/^[a-f0-9]{32}$/i.test(loomVideoId)) {
		throw new Error("The uploaded file has no valid Loom source mapping.");
	}
	const status = await transitionVideoToProcessing({
		videoId: input.videoId,
		rawFileKey: input.rawFileKey,
		processingMessage: input.processingMessage,
	});
	if (status !== "started") return status;

	try {
		await startLoomImportWorkflow({
			videoId: input.videoId,
			userId: input.userId,
			rawFileKey: input.rawFileKey,
			bucketId: input.bucketId,
			loomVideoId,
			reuseExistingRawUpload: true,
			cleanupRawUpload: true,
		});
		return "started";
	} catch (error) {
		if (!(error instanceof LoomImportStartError) || error.canRetry) {
			await setVideoProcessingError(
				input.videoId,
				input.startFailureMessage,
				error,
			);
		}
		throw error;
	}
}

export async function startUploadedLoomFileProcessing({
	video,
	loomVideoId,
	rawFileKey,
	maxBytes,
	expectedBytes,
}: {
	video: typeof videos.$inferSelect;
	loomVideoId: string;
	rawFileKey: string;
	maxBytes?: number;
	expectedBytes?: number;
}) {
	const [bucket] = await Storage.getAccessForVideo(
		decodeStorageVideo(video),
	).pipe(runPromise);
	const head = await bucket
		.headObject(rawFileKey)
		.pipe(
			Effect.retry({
				times: 3,
				schedule: Schedule.exponential("100 millis"),
			}),
			runPromise,
		)
		.catch(() => {
			throw new LoomMigrationError(
				"The uploaded file was not found in storage. Upload it again.",
			);
		});
	if ((head.ContentLength ?? 0) <= 0)
		throw new LoomMigrationError("The uploaded file is empty.");
	if (maxBytes !== undefined && (head.ContentLength ?? 0) > maxBytes) {
		throw new LoomMigrationError("The uploaded Loom file exceeds 10 GB.");
	}
	if (expectedBytes !== undefined && head.ContentLength !== expectedBytes) {
		throw new LoomMigrationError(
			"The uploaded file size differs from the staged file.",
		);
	}
	const processingInput = {
		videoId: video.id,
		userId: video.ownerId,
		rawFileKey,
		bucketId: video.bucket,
		processingMessage: "Processing Loom video...",
		startFailureMessage: "Loom file processing could not start.",
	};
	return bucket.provider === "s3" &&
		(head.ContentLength ?? 0) > LOOM_FILE_SINGLE_UPLOAD_MAX_BYTES
		? startLoomFileProcessingWorkflow({ ...processingInput, loomVideoId })
		: startVideoProcessingWorkflow(processingInput);
}
