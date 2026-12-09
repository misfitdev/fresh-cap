import { createHash, timingSafeEqual } from "node:crypto";
import {
	HttpApi,
	HttpApiBuilder,
	HttpApiEndpoint,
	HttpApiGroup,
	HttpApiSchema,
	HttpServerRequest,
	HttpServerResponse,
} from "@effect/platform";
import { Effect, Layer, Schema } from "effect";
import { z } from "zod";
import { apiToHandler } from "@/lib/server";
import {
	createNativeDirectoryUser,
	getNativeDirectoryUser,
	listNativeDirectoryUsers,
	NativeDirectoryError,
	type NativeDirectoryUser,
	nativeDirectoryConfiguration,
	updateNativeDirectoryUser,
} from "@/lib/sso/directory-sync";

const protocol = "urn:ietf:params:scim:api:messages:2.0:";
const userSchema = "urn:ietf:params:scim:schemas:core:2.0:User";
const id = HttpApiSchema.param("id", Schema.String);
const update = z.object({
	userName: z.string().email().max(255).optional(),
	name: z
		.object({
			givenName: z.string().max(255).optional(),
			familyName: z.string().max(255).optional(),
		})
		.optional(),
	active: z
		.union([
			z.boolean(),
			z
				.string()
				.regex(/^(true|false)$/i)
				.transform((value) => value.toLowerCase() === "true"),
		])
		.optional(),
});
const create = update.extend({ userName: z.string().email().max(255) });
const patch = z.object({
	Operations: z
		.array(
			z.object({
				op: z.string().regex(/^(add|replace)$/i),
				path: z.string().optional(),
				value: z.unknown(),
			}),
		)
		.min(1)
		.max(20),
});

function json(body: unknown, status = 200) {
	return HttpServerResponse.unsafeJson(body, {
		status,
		contentType: "application/scim+json",
		headers: { "Cache-Control": "no-store" },
	});
}

function failure(status: number, detail: string) {
	return json(
		{ schemas: [`${protocol}Error`], status: String(status), detail },
		status,
	);
}

function userJson(user: NativeDirectoryUser) {
	return {
		schemas: [userSchema],
		id: user.id,
		userName: user.email,
		active: user.active,
		name: {
			givenName: user.firstName ?? undefined,
			familyName: user.lastName ?? undefined,
		},
		emails: [{ value: user.email, primary: true }],
		meta: {
			resourceType: "User",
			created: user.createdAt.toISOString(),
			lastModified: user.updatedAt.toISOString(),
		},
	};
}

function digest(value: string) {
	return createHash("sha256").update(value).digest();
}

type DirectoryConfiguration = NonNullable<
	ReturnType<typeof nativeDirectoryConfiguration>
>;

function directoryRequest(
	run: (
		configuration: DirectoryConfiguration,
		request: HttpServerRequest.HttpServerRequest,
	) => Effect.Effect<HttpServerResponse.HttpServerResponse, unknown>,
) {
	return Effect.gen(function* () {
		const request = yield* HttpServerRequest.HttpServerRequest;
		const configuration = nativeDirectoryConfiguration();
		if (!configuration)
			return failure(404, "Directory provisioning is disabled.");
		const provided = request.headers.authorization;
		if (
			!provided ||
			!timingSafeEqual(
				digest(provided),
				digest(`Bearer ${configuration.token}`),
			)
		) {
			return failure(401, "Invalid directory token.");
		}
		return yield* run(configuration, request);
	}).pipe(
		Effect.catchAll((error) => {
			if (error instanceof NativeDirectoryError)
				return Effect.succeed(failure(error.status, error.message));
			if (error instanceof z.ZodError)
				return Effect.succeed(failure(400, "Invalid SCIM request."));
			console.error("[scim] Directory request failed", error);
			return Effect.succeed(failure(500, "Directory request failed."));
		}),
	);
}

const readJson = (request: HttpServerRequest.HttpServerRequest) =>
	request.json.pipe(
		Effect.mapError(
			() => new NativeDirectoryError(400, "Invalid SCIM request body."),
		),
	);

function positiveInt(
	value: string | null,
	fallback: number,
	min: number,
	max: number,
) {
	const number = Number(value);
	if (value === null || !Number.isSafeInteger(number)) return fallback;
	return Math.max(min, Math.min(max, number));
}

function readUpdates(payload: unknown) {
	let fields: Record<string, unknown> = {};
	for (const operation of patch.parse(payload).Operations) {
		switch (operation.path?.toLowerCase()) {
			case undefined:
				fields = { ...fields, ...update.parse(operation.value) };
				break;
			case "active":
				fields.active = operation.value;
				break;
			case "username":
				fields.userName = operation.value;
				break;
			case "name":
				fields.name = operation.value;
				break;
			default:
				throw new NativeDirectoryError(400, "Unsupported SCIM patch path.");
		}
	}
	return update.parse(fields);
}

class Api extends HttpApi.make("DirectoryProvisioningApi").add(
	HttpApiGroup.make("directory")
		.add(
			HttpApiEndpoint.get("configuration")`/api/scim/v2/ServiceProviderConfig`,
		)
		.add(HttpApiEndpoint.get("list")`/api/scim/v2/Users`)
		.add(HttpApiEndpoint.post("create")`/api/scim/v2/Users`)
		.add(HttpApiEndpoint.get("get")`/api/scim/v2/Users/${id}`)
		.add(HttpApiEndpoint.patch("update")`/api/scim/v2/Users/${id}`),
) {}

const ApiLive = HttpApiBuilder.api(Api).pipe(
	Layer.provide(
		HttpApiBuilder.group(Api, "directory", (handlers) =>
			handlers
				.handleRaw("configuration", () =>
					directoryRequest(() =>
						Effect.succeed(
							json({
								schemas: [
									"urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig",
								],
								patch: { supported: true },
								bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
								filter: { supported: true, maxResults: 200 },
								changePassword: { supported: false },
								sort: { supported: false },
								etag: { supported: false },
								authenticationSchemes: [
									{
										type: "oauthbearertoken",
										name: "Bearer token",
										description: "Operator-configured token",
									},
								],
							}),
						),
					),
				)
				.handleRaw("list", () =>
					directoryRequest((configuration, request) =>
						Effect.tryPromise({
							catch: (error) => error,
							try: async () => {
								const query = new URL(request.url, "https://scim.invalid")
									.searchParams;
								const filter = query.get("filter");
								const match = filter?.match(/^userName\s+eq\s+"([^"\\]+)"$/i);
								if (filter && !match?.[1])
									return failure(
										400,
										"Only a userName equality filter is supported.",
									);
								const start = positiveInt(
									query.get("startIndex"),
									1,
									1,
									Number.MAX_SAFE_INTEGER,
								);
								const count = positiveInt(query.get("count"), 100, 0, 200);
								const { total, results } = await listNativeDirectoryUsers(
									configuration.organizationId,
									{
										start,
										count,
										email: match?.[1]?.toLowerCase() ?? null,
									},
								);
								return json({
									schemas: [`${protocol}ListResponse`],
									totalResults: total,
									startIndex: start,
									itemsPerPage: results.length,
									Resources: results.map(userJson),
								});
							},
						}),
					),
				)
				.handleRaw("get", ({ path }) =>
					directoryRequest(({ organizationId }) =>
						Effect.tryPromise({
							catch: (error) => error,
							try: async () =>
								json(
									userJson(
										await getNativeDirectoryUser(organizationId, path.id),
									),
								),
						}),
					),
				)
				.handleRaw("create", () =>
					directoryRequest((configuration, request) =>
						Effect.gen(function* () {
							const payload = yield* readJson(request);
							return yield* Effect.tryPromise({
								catch: (error) => error,
								try: async () => {
									const fields = create.parse(payload);
									const user = await createNativeDirectoryUser(configuration, {
										email: fields.userName,
										active: fields.active,
										firstName: fields.name?.givenName,
										lastName: fields.name?.familyName,
									});
									return json(userJson(user), 201);
								},
							});
						}),
					),
				)
				.handleRaw("update", ({ path }) =>
					directoryRequest((configuration, request) =>
						Effect.gen(function* () {
							const payload = yield* readJson(request);
							return yield* Effect.tryPromise({
								catch: (error) => error,
								try: async () => {
									const fields = readUpdates(payload);
									if (fields.userName) {
										const existing = await getNativeDirectoryUser(
											configuration.organizationId,
											path.id,
										);
										if (existing.email !== fields.userName.toLowerCase())
											return failure(
												400,
												"Directory user names cannot be reassigned.",
											);
									}
									return json(
										userJson(
											await updateNativeDirectoryUser(configuration, path.id, {
												active: fields.active,
												firstName: fields.name?.givenName,
												lastName: fields.name?.familyName,
											}),
										),
									);
								},
							});
						}),
					),
				),
		),
	),
);

const handler = apiToHandler(ApiLive);
export const GET = handler;
export const POST = handler;
export const PATCH = handler;
