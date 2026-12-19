import type { Video } from "@cap/web-domain";
import { sql } from "drizzle-orm";
import type { MySqlUpdateSetSource } from "drizzle-orm/mysql-core";
import { videoGates } from "./fresh-schema.ts";
import { nanoId } from "./helpers.ts";
import type { db } from "./index.ts";

type Executor = Pick<ReturnType<typeof db>, "insert">;

export type VideoGateChange = {
	email?: "disable" | "ensure" | "rotate";
	rotateLink?: boolean;
};

export async function writeVideoGates(
	executor: Executor,
	videoId: Video.VideoId,
	change: VideoGateChange,
) {
	const { email, rotateLink } = change;
	if (email === undefined && !rotateLink) return;

	const emailVersion = nanoId();
	const linkVersion = nanoId();
	const set: MySqlUpdateSetSource<typeof videoGates> = {};
	if (email === "disable") set.emailGateVersion = null;
	if (email === "rotate") set.emailGateVersion = emailVersion;
	if (email === "ensure")
		set.emailGateVersion = sql`COALESCE(${videoGates.emailGateVersion}, ${emailVersion})`;
	if (rotateLink) set.linkGateVersion = linkVersion;

	await executor
		.insert(videoGates)
		.values({
			videoId,
			emailGateVersion:
				email === "ensure" || email === "rotate" ? emailVersion : null,
			linkGateVersion: rotateLink ? linkVersion : null,
		})
		.onDuplicateKeyUpdate({ set });
}
