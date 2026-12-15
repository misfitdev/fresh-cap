import { db } from "@cap/database";
import { getCurrentUser } from "@cap/database/auth/session";
import { videoViewerEmails } from "@cap/database/schema";
import {
	HttpApi,
	HttpApiBuilder,
	HttpApiEndpoint,
	HttpApiError,
	HttpApiGroup,
	HttpServerResponse,
} from "@effect/platform";
import { desc, eq } from "drizzle-orm";
import { Effect, Layer } from "effect";
import { getOrganizationAccess } from "@/actions/organization/authorization";
import { canManageOrganizationSettings } from "@/lib/permissions/roles";
import { apiToHandler } from "@/lib/server";

class Api extends HttpApi.make("VideoViewerEmailsExportApi").add(
	HttpApiGroup.make("root").add(
		HttpApiEndpoint.get("download")`/api/settings/organization/viewer-emails`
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
			handlers.handle("download", () =>
				Effect.gen(function* () {
					const user = yield* Effect.tryPromise(getCurrentUser);
					if (!user) return yield* new HttpApiError.Unauthorized();
					const { activeOrganizationId } = user;
					if (!activeOrganizationId) return yield* new HttpApiError.Forbidden();

					const access = yield* Effect.tryPromise(() =>
						getOrganizationAccess(user.id, activeOrganizationId),
					);
					if (!canManageOrganizationSettings(access?.role))
						return yield* new HttpApiError.Forbidden();

					const leads = yield* Effect.tryPromise(() =>
						db()
							.select({
								email: videoViewerEmails.email,
								video: videoViewerEmails.videoTitle,
								firstUnlockedAt: videoViewerEmails.firstUnlockedAt,
							})
							.from(videoViewerEmails)
							.where(eq(videoViewerEmails.orgId, activeOrganizationId))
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
