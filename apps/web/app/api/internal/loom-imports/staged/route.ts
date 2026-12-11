import { createHash, timingSafeEqual } from "node:crypto";
import { buildEnv } from "@cap/env/build";
import {
	HttpApi,
	HttpApiBuilder,
	HttpApiEndpoint,
	HttpApiError,
	HttpApiGroup,
	HttpServerRequest,
} from "@effect/platform";
import { Effect, Layer, Schema } from "effect";
import { LoomMigrationError } from "@/lib/loom-migration-state";
import { stagedLoomImport, stagedLoomPayload } from "@/lib/loom-staged-import";
import { apiToHandler } from "@/lib/server";

class Api extends HttpApi.make("StagedLoomImportApi").add(
	HttpApiGroup.make("root").add(
		HttpApiEndpoint.post("import")`/api/internal/loom-imports/staged`
			.setPayload(stagedLoomPayload)
			.addSuccess(
				Schema.Struct({
					status: Schema.String,
					organization: Schema.optional(Schema.String),
					videoId: Schema.optional(Schema.String),
					owner: Schema.optional(Schema.String),
					rawKey: Schema.optional(Schema.String),
					message: Schema.optional(Schema.String),
				}),
			)
			.addError(HttpApiError.NotFound)
			.addError(HttpApiError.Unauthorized)
			.addError(HttpApiError.InternalServerError),
	),
) {}

function digest(value: string) {
	return createHash("sha256").update(value, "utf8").digest();
}

const ApiLive = HttpApiBuilder.api(Api).pipe(
	Layer.provide(
		HttpApiBuilder.group(Api, "root", (handlers) =>
			handlers.handle("import", ({ payload }) =>
				Effect.gen(function* () {
					const request = yield* HttpServerRequest.HttpServerRequest;
					const secret = process.env.LOOM_STAGED_IMPORT_SECRET;
					if (buildEnv.NEXT_PUBLIC_IS_CAP === "true" || !secret)
						return yield* new HttpApiError.NotFound();
					const header = request.headers["x-loom-staged-import-secret"];
					if (!header || !timingSafeEqual(digest(header), digest(secret)))
						return yield* new HttpApiError.Unauthorized();

					return yield* Effect.tryPromise({
						try: () => stagedLoomImport(payload),
						catch: (error) => error,
					}).pipe(
						Effect.catchAll((error) =>
							error instanceof LoomMigrationError
								? Effect.succeed({ status: "blocked", message: error.message })
								: Effect.logError("Staged Loom import failed", error).pipe(
										Effect.zipRight(
											Effect.fail(new HttpApiError.InternalServerError()),
										),
									),
						),
					);
				}),
			),
		),
	),
);

export const POST = apiToHandler(ApiLive);
export const maxDuration = 300;
export const dynamic = "force-dynamic";
