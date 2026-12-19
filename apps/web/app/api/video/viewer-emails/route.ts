import { db } from "@cap/database";
import { getCurrentUser } from "@cap/database/auth/session";
import { videoViewerEmails } from "@cap/database/fresh-schema";
import { Video } from "@cap/web-domain";
import {
	HttpApi,
	HttpApiBuilder,
	HttpApiEndpoint,
	HttpApiError,
	HttpApiGroup,
	HttpServerResponse,
} from "@effect/platform";
import { desc } from "drizzle-orm";
import { Effect, Layer, Schema } from "effect";
import { apiToHandler } from "@/lib/server";
import {
	getVideoViewerEmailAccess,
	videoViewerEmailScope,
} from "@/lib/video-viewer-email-access";

class Api extends HttpApi.make("VideoViewerEmailsExportApi").add(
	HttpApiGroup.make("root").add(
		HttpApiEndpoint.get("download")`/api/video/viewer-emails`
			.setUrlParams(Schema.Struct({ videoId: Video.VideoId }))
			.addError(HttpApiError.Unauthorized)
			.addError(HttpApiError.Forbidden)
			.addError(HttpApiError.InternalServerError),
	),
) {}

function csvCell(value: string) {
	const safe = /^\s*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(value)
		? `'${value}`
		: value;
	return `"${safe.replaceAll('"', '""')}"`;
}

const ApiLive = HttpApiBuilder.api(Api).pipe(
	Layer.provide(
		HttpApiBuilder.group(Api, "root", (handlers) =>
			handlers.handle("download", ({ urlParams: { videoId } }) =>
				Effect.gen(function* () {
					const user = yield* Effect.tryPromise(getCurrentUser);
					if (!user) return yield* new HttpApiError.Unauthorized();

					const access = yield* Effect.tryPromise(() =>
						getVideoViewerEmailAccess(user.id, videoId),
					);
					if (!access) return yield* new HttpApiError.Forbidden();

					const leads = yield* Effect.tryPromise(() =>
						db()
							.select({
								email: videoViewerEmails.email,
								video: videoViewerEmails.videoTitle,
								firstUnlockedAt: videoViewerEmails.firstUnlockedAt,
							})
							.from(videoViewerEmails)
							.where(videoViewerEmailScope(videoId, access.orgId))
							.orderBy(desc(videoViewerEmails.id)),
					);

					const records = leads.map(({ email, video, firstUnlockedAt }) =>
						[email, video, firstUnlockedAt.toISOString()]
							.map(csvCell)
							.join(","),
					);
					const csv = ["Email,Video,First unlocked (UTC)", ...records, ""].join(
						"\r\n",
					);
					return HttpServerResponse.text(csv, {
						contentType: "text/csv; charset=utf-8",
						headers: {
							"Content-Disposition":
								'attachment; filename="cap-video-leads.csv"',
							"Cache-Control": "private, no-store",
							"X-Content-Type-Options": "nosniff",
						},
					});
				}).pipe(
					Effect.catchTag("UnknownException", () =>
						Effect.fail(new HttpApiError.InternalServerError()),
					),
				),
			),
		),
	),
);

export const GET = apiToHandler(ApiLive);
export const dynamic = "force-dynamic";
