import { createHash } from "node:crypto";
import { db } from "@cap/database";
import { nanoId } from "@cap/database/helpers";
import {
	folders,
	importedVideos,
	organizations,
	sharedVideos,
	spaceMembers,
	spaces,
	spaceVideos,
	videos,
	videoUploads,
} from "@cap/database/schema";
import { Storage } from "@cap/web-backend";
import { Folder, Organisation, Space, Video } from "@cap/web-domain";
import { and, eq, isNull } from "drizzle-orm";
import { Option, Schema } from "effect";
import {
	getOrganizationMemberByEmail,
	isValidImportEmail,
	type LoomImportTransaction,
	normalizeImportEmail,
} from "@/lib/loom-csv-import";
import { startUploadedLoomFileProcessing } from "@/lib/loom-file-processing";
import { LOOM_IMPORT_MAX_BYTES } from "@/lib/loom-import-limits";
import { LoomMigrationError } from "@/lib/loom-migration-state";
import { runPromise } from "@/lib/server";

const nonemptyText = Schema.Trimmed.pipe(
	Schema.minLength(1),
	Schema.maxLength(255),
);
const placementSchema = Schema.Struct({
	space: nonemptyText,
	folders: Schema.Array(nonemptyText).pipe(Schema.maxItems(32)),
});
const organizationSchema = Schema.String.pipe(
	Schema.pattern(/^[A-Za-z0-9_-]{15}$/),
);
const videoSchema = Schema.Struct({
	action: Schema.Literal("preview", "prepare", "complete", "status"),
	org: organizationSchema,
	loomWorkspace: Schema.String.pipe(Schema.pattern(/^[a-zA-Z0-9_-]{10,64}$/)),
	loomVideo: Schema.String.pipe(Schema.pattern(/^[a-f0-9]{32}$/i)),
	email: nonemptyText,
	title: nonemptyText,
	bucket: Schema.String.pipe(
		Schema.pattern(/^[a-z0-9][a-z0-9_.-]{1,221}[a-z0-9]$/),
	),
	size: Schema.Int.pipe(Schema.between(1, LOOM_IMPORT_MAX_BYTES)),
	checksum: Schema.String.pipe(Schema.pattern(/^[A-Za-z0-9+/]{6}==$/)),
	placements: Schema.Array(placementSchema).pipe(Schema.maxItems(100)),
});
const structureSchema = Schema.Struct({
	action: Schema.Literal("preview-structure", "apply-structure"),
	org: organizationSchema,
	placements: Schema.Array(placementSchema).pipe(Schema.maxItems(100)),
});

export const stagedLoomPayload = Schema.Union(videoSchema, structureSchema);

const uploadingMessage = "Copying staged Loom video...";

type Org = Pick<typeof organizations.$inferSelect, "id" | "ownerId" | "name">;
type Placement = typeof placementSchema.Type;
type StagedVideo = typeof videoSchema.Type;

async function getOrganization(
	tx: LoomImportTransaction,
	orgId: Organisation.OrganisationId,
	write: boolean,
) {
	const query = tx
		.select({
			id: organizations.id,
			ownerId: organizations.ownerId,
			name: organizations.name,
		})
		.from(organizations)
		.where(and(eq(organizations.id, orgId), isNull(organizations.tombstoneAt)))
		.limit(1);
	const [org] = await (write ? query.for("update") : query);
	if (!org)
		throw new LoomMigrationError(
			"The destination Fresh Cap workspace does not exist.",
		);
	return org;
}

async function resolveSpace(
	tx: LoomImportTransaction,
	org: Org,
	name: string,
	write: boolean,
) {
	const matches = await tx
		.select()
		.from(spaces)
		.where(and(eq(spaces.organizationId, org.id), eq(spaces.name, name)))
		.limit(2);
	const [space] = matches;
	if (
		matches.length > 1 ||
		(space &&
			(space.name !== name ||
				space.privacy !== "Public" ||
				space.public ||
				space.password))
	) {
		throw new LoomMigrationError(`Conflicting destination space: ${name}`);
	}
	if (!space && !write) return null;
	const spaceId = space?.id ?? Space.SpaceId.make(nanoId());
	if (!space) {
		await tx.insert(spaces).values({
			id: spaceId,
			organizationId: org.id,
			name,
			createdById: org.ownerId,
			privacy: "Public",
			public: false,
		});
		await tx.insert(spaceMembers).values({
			id: nanoId(),
			spaceId,
			userId: org.ownerId,
			role: "admin",
		});
	}

	return spaceId;
}

async function resolvePath(
	tx: LoomImportTransaction,
	org: Org,
	path: Placement,
	write: boolean,
) {
	const isOrganizationRoot = path.space === `All ${org.name}`;
	const spaceId = isOrganizationRoot
		? org.id
		: await resolveSpace(tx, org, path.space, write);
	if (!spaceId) return null;

	let folderId: Folder.FolderId | null = null;
	for (const name of path.folders) {
		const matches = await tx
			.select()
			.from(folders)
			.where(
				and(
					eq(folders.organizationId, org.id),
					eq(folders.spaceId, spaceId),
					folderId === null
						? isNull(folders.parentId)
						: eq(folders.parentId, folderId),
					eq(folders.name, name),
				),
			)
			.limit(2);
		const [folder] = matches;
		if (
			matches.length > 1 ||
			(folder && (folder.name !== name || folder.public))
		) {
			throw new LoomMigrationError(
				`Conflicting destination folder: ${path.space} / ${path.folders.join(" / ")}`,
			);
		}
		if (!folder && !write) return null;
		const id: Folder.FolderId = folder?.id ?? Folder.FolderId.make(nanoId());
		if (!folder) {
			await tx.insert(folders).values({
				id,
				organizationId: org.id,
				spaceId,
				name,
				parentId: folderId,
				createdById: org.ownerId,
				public: false,
			});
		}
		folderId = id;
	}
	return { spaceId, folderId, isOrganizationRoot };
}

async function restorePaths(
	tx: LoomImportTransaction,
	org: Org,
	placements: readonly Placement[],
	write: boolean,
	videoId?: Video.VideoId,
) {
	for (const path of placements) {
		const placement = await resolvePath(tx, org, path, write);
		if (!placement || !videoId) continue;

		const { spaceId, folderId, isOrganizationRoot } = placement;
		const existing = isOrganizationRoot
			? await tx
					.select({ folderId: sharedVideos.folderId })
					.from(sharedVideos)
					.where(
						and(
							eq(sharedVideos.organizationId, org.id),
							eq(sharedVideos.videoId, videoId),
						),
					)
			: await tx
					.select({ folderId: spaceVideos.folderId })
					.from(spaceVideos)
					.where(
						and(
							eq(spaceVideos.spaceId, spaceId),
							eq(spaceVideos.videoId, videoId),
						),
					);
		if (
			existing.some((row) => row.folderId !== folderId) ||
			existing.length > 1
		) {
			throw new LoomMigrationError(
				`The video already has a different placement in ${path.space}.`,
			);
		}
		if (!write || existing.length) continue;
		if (isOrganizationRoot) {
			await tx.insert(sharedVideos).values({
				id: nanoId(),
				organizationId: org.id,
				folderId,
				videoId,
				sharedByUserId: org.ownerId,
			});
		} else {
			await tx.insert(spaceVideos).values({
				id: nanoId(),
				spaceId,
				folderId,
				videoId,
				addedById: org.ownerId,
			});
		}
	}
}

function videoIdentity(input: StagedVideo) {
	const source = input.loomVideo.toLowerCase();
	const fingerprint = createHash("sha256")
		.update(
			JSON.stringify([
				input.org,
				input.loomWorkspace,
				source,
				input.size,
				input.checksum,
			]),
		)
		.digest("base64url");
	return { source, videoId: Video.VideoId.make(fingerprint.slice(0, 15)) };
}

async function inspectVideo(
	tx: LoomImportTransaction,
	org: Org,
	input: StagedVideo,
) {
	const email = normalizeImportEmail(input.email);
	const owner =
		isValidImportEmail(email) &&
		(await getOrganizationMemberByEmail(org.id, email, tx));
	if (!owner || normalizeImportEmail(owner.email) !== email)
		throw new LoomMigrationError(
			`Original owner is missing from this workspace: ${email}`,
		);
	const { source, videoId } = videoIdentity(input);
	const [record] = await tx
		.select({ video: videos, upload: videoUploads })
		.from(importedVideos)
		.leftJoin(
			videos,
			and(
				eq(videos.id, importedVideos.id),
				eq(videos.orgId, importedVideos.orgId),
			),
		)
		.leftJoin(videoUploads, eq(videoUploads.videoId, importedVideos.id))
		.where(
			and(
				eq(importedVideos.orgId, org.id),
				eq(importedVideos.source, "loom"),
				eq(importedVideos.sourceId, source),
			),
		)
		.limit(1);
	if (
		record &&
		(!record.video ||
			record.video.id !== videoId ||
			record.video.ownerId !== owner.userId ||
			record.video.public ||
			(record.upload && record.upload.total !== input.size))
	) {
		throw new LoomMigrationError(
			"This Loom ID already has a conflicting Cap import. Review the existing import before continuing.",
		);
	}
	return {
		source,
		videoId,
		owner,
		video: record?.video,
		upload: record?.upload,
	};
}

async function getTarget({
	input,
	org,
	owner,
	videoId,
	video,
}: {
	input: StagedVideo;
	org: Org;
	owner: Awaited<ReturnType<typeof inspectVideo>>["owner"];
	videoId: Video.VideoId;
	video: typeof videos.$inferSelect | null | undefined;
}) {
	const rawKey = `${owner.userId}/${videoId}/raw-upload.mp4`;
	const target = await Storage.createUploadTargetForUser(
		owner.userId,
		rawKey,
		{ contentType: "video/mp4", method: "put" },
		org.id,
	).pipe(runPromise);
	const bucketId = Option.getOrNull(target.bucketId);
	const storageIntegrationId = Option.getOrNull(target.storageIntegrationId);
	const url = new URL(target.upload.url);
	if (
		storageIntegrationId ||
		target.upload.type !== "put" ||
		url.protocol !== "https:" ||
		url.port ||
		url.username ||
		url.password ||
		!(
			(url.hostname === "storage.googleapis.com" &&
				decodeURIComponent(url.pathname) === `/${input.bucket}/${rawKey}`) ||
			(url.hostname === `${input.bucket}.storage.googleapis.com` &&
				decodeURIComponent(url.pathname) === `/${rawKey}`)
		) ||
		(video && video.bucket !== bucketId) ||
		(video && video.storageIntegrationId !== storageIntegrationId)
	) {
		throw new LoomMigrationError(
			"The original owner's Cap storage does not match the staging GCS bucket.",
		);
	}
	return { rawKey, bucketId };
}

export async function stagedLoomImport(input: typeof stagedLoomPayload.Type) {
	const orgId = Organisation.OrganisationId.make(input.org);
	if (!("loomVideo" in input)) {
		return db().transaction(async (tx) => {
			const write = input.action === "apply-structure";
			const org = await getOrganization(tx, orgId, write);
			await restorePaths(tx, org, input.placements, write);
			return {
				status: write ? "structure-restored" : "structure-checked",
				organization: org.name,
			};
		});
	}

	const result = await db().transaction(async (tx) => {
		const write = input.action === "prepare" || input.action === "complete";
		const org = await getOrganization(tx, orgId, write);
		const { source, videoId, owner, video, upload } = await inspectVideo(
			tx,
			org,
			input,
		);
		const info = { organization: org.name, videoId, owner: owner.email };
		const phase = upload?.phase ?? (video ? "complete" : "unregistered");
		if (input.action === "status") {
			return { result: { ...info, status: phase } };
		}

		await restorePaths(tx, org, input.placements, false, videoId);
		if (
			phase === "complete" ||
			phase === "processing" ||
			phase === "generating_thumbnail"
		) {
			if (input.action === "complete") {
				await restorePaths(tx, org, input.placements, true, videoId);
			}
			return { result: { ...info, status: phase } };
		}

		if (
			upload?.phase === "uploading" &&
			upload.processingMessage !== uploadingMessage
		) {
			throw new LoomMigrationError(
				"The existing upload is managed by another importer.",
			);
		}
		const { rawKey, bucketId } = await getTarget({
			input,
			org,
			owner,
			videoId,
			video,
		});
		if (upload?.rawFileKey && upload.rawFileKey !== rawKey) {
			throw new LoomMigrationError(
				"The existing upload path conflicts with the original owner's recording path.",
			);
		}
		if (input.action === "preview") {
			return {
				result: { ...info, status: upload ? "would-resume" : "would-register" },
			};
		}
		if (input.action === "complete") {
			if (!video)
				throw new LoomMigrationError(
					"Prepare and copy the recording before completing.",
				);
			return { result: info, processing: { video, rawKey, source } };
		}
		if (!video) {
			await tx.insert(videos).values({
				id: videoId,
				name: input.title,
				ownerId: owner.userId,
				orgId,
				source: { type: "webMP4" },
				bucket: bucketId,
				public: false,
			});
			await tx.insert(videoUploads).values({
				videoId,
				rawFileKey: rawKey,
				mode: "singlepart",
				phase: "uploading",
				processingMessage: uploadingMessage,
				total: input.size,
			});
			await tx
				.insert(importedVideos)
				.values({ id: videoId, orgId, source: "loom", sourceId: source });
		}
		return { result: { ...info, status: "copy", rawKey } };
	});
	if (!result.processing) return result.result;

	const { video, rawKey, source } = result.processing;
	const status = await startUploadedLoomFileProcessing({
		video,
		rawFileKey: rawKey,
		loomVideoId: source,
		expectedBytes: input.size,
		maxBytes: LOOM_IMPORT_MAX_BYTES,
	});
	await db().transaction(async (tx) => {
		const org = await getOrganization(tx, orgId, true);
		const current = await inspectVideo(tx, org, input);
		if (!current.video)
			throw new LoomMigrationError(
				"The recording disappeared before placement.",
			);
		await restorePaths(tx, org, input.placements, true, video.id);
	});
	return { ...result.result, status };
}
