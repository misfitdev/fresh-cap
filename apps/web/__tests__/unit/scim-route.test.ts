import { beforeEach, expect, it, vi } from "vitest";
import { GET, PATCH, POST } from "@/app/api/scim/v2/[...route]/route";

const fixture = vi.hoisted(() => ({
	enabled: true,
	token: "a-local-scim-test-token-with-32-characters",
	list: vi.fn(),
	create: vi.fn(),
	update: vi.fn(),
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
vi.mock("@/lib/sso/directory-sync", () => ({
	nativeDirectoryConfiguration: () =>
		fixture.enabled
			? {
					organizationId: "org-1",
					token: fixture.token,
					domains: "example.com",
				}
			: null,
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
	fixture.list.mockResolvedValue({ total: 1, results: [user] });
	fixture.create.mockResolvedValue(user);
	fixture.update.mockResolvedValue({ ...user, active: false });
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
