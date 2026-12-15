import { timingSafeEqual } from "node:crypto";
import {
	HttpApi,
	HttpApiBuilder,
	HttpApiEndpoint,
	HttpApiError,
	HttpApiGroup,
	HttpServerRequest,
} from "@effect/platform";
import { Effect, Layer, Schema } from "effect";
import { apiToHandler } from "@/lib/server";
import { syncVideoViewerEmails } from "@/lib/video-viewer-email-sheet";

class Api extends HttpApi.make("VideoViewerEmailsApi").add(
	HttpApiGroup.make("root").add(
		HttpApiEndpoint.get("sync")`/api/cron/video-viewer-emails`
			.addSuccess(
				Schema.Struct({ configured: Schema.Boolean, synced: Schema.Number }),
			)
			.addError(HttpApiError.Unauthorized)
			.addError(HttpApiError.InternalServerError),
	),
) {}

const ApiLive = HttpApiBuilder.api(Api).pipe(
	Layer.provide(
		HttpApiBuilder.group(Api, "root", (handlers) =>
			handlers.handle("sync", () =>
				Effect.gen(function* () {
					const request = yield* HttpServerRequest.HttpServerRequest;
					const secret = process.env.CRON_SECRET;
					if (!secret) return yield* new HttpApiError.Unauthorized();
					const expected = Buffer.from(`Bearer ${secret}`);
					const supplied = Buffer.from(request.headers.authorization ?? "");
					if (
						supplied.length !== expected.length ||
						!timingSafeEqual(supplied, expected)
					)
						return yield* new HttpApiError.Unauthorized();

					return yield* Effect.tryPromise({
						try: syncVideoViewerEmails,
						catch: () => new HttpApiError.InternalServerError(),
					});
				}),
			),
		),
	),
);

export const GET = apiToHandler(ApiLive);
export const dynamic = "force-dynamic";
