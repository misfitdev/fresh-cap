import { createHash } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { DELETE, GET, PATCH, POST } from "@/app/api/scim/v2/[...route]/route";

const fixture = vi.hoisted(() => ({
	enabled: true,
	token: "a-local-scim-test-token-with-32-characters",
	list: vi.fn(),
	create: vi.fn(),
	update: vi.fn(),
	remove: vi.fn(),
	workspaces: vi.fn(),
}));
vi.mock("@/lib/server", async () => {
	const { HttpApiBuilder, HttpServer } = await import("@effect/platform");
	const { Layer } = await import("effect");
	return {
		apiToHandler: (api: Parameters<typeof Layer.mergeAll>[0]) => {
			const { handler } = HttpApiBuilder.toWebHandler(
				Layer.mergeAll(api, HttpServer.layerContext) as never,
			);
			return (request: Request) => handler(request);
		},
	};
});
vi.mock("@cap/env", () => ({
	buildEnv: { NEXT_PUBLIC_IS_CAP: "false" },
	serverEnv: () =>
		fixture.enabled
			? {
					SCIM_BEARER_TOKEN: fixture.token,
					SCIM_ORGANIZATION_ID: "org-1",
					SCIM_EMAIL_DOMAINS: "example.com",
				}
			: {},
}));
vi.mock("@cap/database", () => ({
	db: () => ({
		select: () => ({
			from: () => ({
				where: () => ({ orderBy: () => ({ limit: fixture.workspaces }) }),
			}),
		}),
	}),
}));
vi.mock("@/lib/sso/directory-sync", () => ({
	NativeDirectoryError: class extends Error {
		constructor(
			readonly status: number,
			message: string,
		) {
			super(message);
		}
	},
	listNativeDirectoryUsers: fixture.list,
	createNativeDirectoryUser: fixture.create,
	updateNativeDirectoryUser: fixture.update,
	deleteNativeDirectoryUser: fixture.remove,
	getNativeDirectoryUser: vi.fn(),
}));

const user = {
	id: "directory-user",
	email: "employee@example.com",
	active: true,
	firstName: "Employee",
	lastName: null,
	createdAt: new Date("2026-01-01T00:00:00Z"),
	updatedAt: new Date("2026-01-01T00:00:00Z"),
};

beforeEach(() => {
	fixture.enabled = true;
	fixture.workspaces.mockResolvedValue([]);
	fixture.list.mockResolvedValue({ total: 1, results: [user] });
	fixture.create.mockResolvedValue(user);
	fixture.update.mockResolvedValue({ ...user, active: false });
	fixture.remove.mockReset();
	fixture.remove.mockResolvedValue(undefined);
});

function request(path: string, method: string, token: string, body?: unknown) {
	return new Request(`https://fresh-cap.example/api/scim/v2/${path}`, {
		method,
		headers: {
			authorization: `Bearer ${token}`,
			"content-type": "application/scim+json",
		},
		body: body ? JSON.stringify(body) : undefined,
	});
}

it("rejects unauthorized and unconfigured requests before reading the directory", async () => {
	expect((await GET(request("Users", "GET", "wrong-token"))).status).toBe(401);
	fixture.enabled = false;
	expect((await GET(request("Users", "GET", fixture.token))).status).toBe(404);
	expect(fixture.list).not.toHaveBeenCalled();
});

it("advertises the User schema to authenticated provisioning clients", async () => {
	const userSchema = "urn:ietf:params:scim:schemas:core:2.0:User";
	expect((await GET(request("Schemas", "GET", "wrong-token"))).status).toBe(
		401,
	);
	const list = await GET(request("Schemas", "GET", fixture.token));
	expect(list.status).toBe(200);
	expect(list.headers.get("content-type")).toContain("application/scim+json");
	expect(await list.json()).toMatchObject({
		totalResults: 1,
		Resources: [
			{
				id: userSchema,
				attributes: expect.arrayContaining([
					{
						name: "userName",
						type: "string",
						required: true,
						multiValued: false,
						description: "The user's primary email address",
						caseExact: false,
						mutability: "readWrite",
						returned: "default",
						uniqueness: "server",
					},
					expect.objectContaining({
						name: "active",
						type: "boolean",
						mutability: "readWrite",
					}),
					expect.objectContaining({ name: "emails", mutability: "readOnly" }),
				]),
			},
		],
	});
	const schema = await GET(
		request(`Schemas/${encodeURIComponent(userSchema)}`, "GET", fixture.token),
	);
	expect(schema.status).toBe(200);
	expect(await schema.json()).toMatchObject({ id: userSchema });
	expect(
		(await GET(request("Schemas/other", "GET", fixture.token))).status,
	).toBe(404);
});

it("applies separate given and family name patches together", async () => {
	const response = await PATCH(
		request(`Users/${user.id}`, "PATCH", fixture.token, {
			Operations: [
				{ op: "replace", path: "name.givenName", value: "Ada" },
				{
					op: "replace",
					path: "urn:ietf:params:scim:schemas:core:2.0:User:name.familyName",
					value: "Lovelace",
				},
			],
		}),
	);
	expect(response.status).toBe(200);
	expect(fixture.update).toHaveBeenLastCalledWith(
		expect.objectContaining({ organizationId: "org-1" }),
		user.id,
		expect.objectContaining({ firstName: "Ada", lastName: "Lovelace" }),
	);
});

it("passes email changes to the existing SCIM resource", async () => {
	const response = await PATCH(
		request(`Users/${user.id}`, "PATCH", fixture.token, {
			Operations: [
				{ op: "replace", path: "userName", value: "new@example.com" },
			],
		}),
	);
	expect(response.status).toBe(200);
	expect(fixture.update).toHaveBeenLastCalledWith(
		expect.objectContaining({ organizationId: "org-1" }),
		user.id,
		expect.objectContaining({ email: "new@example.com" }),
	);
});

it("deprovisions a directory user only with the authenticated workspace's token", async () => {
	const path = `Users/${user.id}?organizationId=another`;
	expect((await DELETE(request(path, "DELETE", "wrong-token"))).status).toBe(
		401,
	);
	expect(fixture.remove).not.toHaveBeenCalled();
	const response = await DELETE(request(path, "DELETE", fixture.token));
	expect(response.status).toBe(204);
	expect(await response.text()).toBe("");
	expect(fixture.remove).toHaveBeenCalledExactlyOnceWith(
		{ organizationId: "org-1", domains: "example.com" },
		user.id,
	);
});

it("keeps directory deletion protection errors in the SCIM response", async () => {
	const { NativeDirectoryError } = await import("@/lib/sso/directory-sync");
	fixture.remove.mockRejectedValueOnce(
		new NativeDirectoryError(
			409,
			"The workspace owner cannot be deprovisioned.",
		),
	);
	const response = await DELETE(
		request(`Users/${user.id}`, "DELETE", fixture.token),
	);
	expect(response.status).toBe(409);
	expect(await response.json()).toMatchObject({
		status: "409",
		detail: "The workspace owner cannot be deprovisioned.",
	});
});

it("derives workspace scope from the server configuration", async () => {
	const filter = encodeURIComponent('userName eq "employee@example.com"');
	const response = await GET(
		request(
			`Users?filter=${filter}&organizationId=another`,
			"GET",
			fixture.token,
		),
	);
	expect(response.status).toBe(200);
	expect(fixture.list).toHaveBeenCalledWith("org-1", {
		start: 1,
		count: 100,
		email: user.email,
	});
	expect(await response.json()).toMatchObject({
		totalResults: 1,
		Resources: [{ userName: user.email }],
	});
});

it("accepts a generated token only for the workspace with its current hash", async () => {
	fixture.enabled = false;
	const token = "newly-generated-directory-token";
	const tokenHash = createHash("sha256")
		.update(`Bearer ${token}`)
		.digest("hex");
	fixture.workspaces.mockResolvedValue([
		{
			id: "configured-workspace",
			configured: 1,
			metadata: { freshCapScim: { domains: "example.com", tokenHash } },
		},
		{ id: "another-workspace", configured: 0, metadata: null },
	]);
	expect((await GET(request("Users", "GET", fixture.token))).status).toBe(401);
	expect((await GET(request("Users", "GET", token))).status).toBe(200);
	expect(fixture.list).toHaveBeenCalledWith(
		"configured-workspace",
		expect.anything(),
	);
});

it("provisions and deactivates users using SCIM messages", async () => {
	const created = await POST(
		request("Users", "POST", fixture.token, { userName: user.email }),
	);
	expect(created.status).toBe(201);
	expect(fixture.create).toHaveBeenCalledWith(
		expect.objectContaining({ organizationId: "org-1" }),
		expect.objectContaining({ email: user.email }),
	);
	const updated = await PATCH(
		request(`Users/${user.id}`, "PATCH", fixture.token, {
			Operations: [{ op: "Replace", path: "active", value: "False" }],
		}),
	);
	expect(updated.status).toBe(200);
	expect(fixture.update).toHaveBeenCalledWith(
		expect.objectContaining({ organizationId: "org-1" }),
		user.id,
		expect.objectContaining({ active: false }),
	);
	expect(await updated.json()).toMatchObject({ id: user.id, active: false });
});
