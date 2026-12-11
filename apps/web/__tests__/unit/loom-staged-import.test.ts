import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	transaction: vi.fn(),
	member: vi.fn(),
	start: vi.fn(),
}));

vi.mock("@cap/database", () => ({
	db: () => ({ transaction: mocks.transaction }),
}));
vi.mock("@/lib/loom-csv-import", () => ({
	getOrganizationMemberByEmail: mocks.member,
	isValidImportEmail: () => true,
	normalizeImportEmail: (email: string) => email.toLowerCase(),
}));
vi.mock("@/lib/loom-file-processing", () => ({
	startUploadedLoomFileProcessing: mocks.start,
}));
vi.mock("@/lib/server", () => ({ runPromise: vi.fn() }));

import { stagedLoomImport } from "@/lib/loom-staged-import";

const input = {
	org: "organization-id",
	loomWorkspace: "loom-workspace-id",
	loomVideo: "a".repeat(32),
	email: "original@example.com",
	title: "Recording",
	bucket: "staging-bucket",
	size: 123,
	checksum: "AAAAAA==",
	placements: [],
};
const videoId = createHash("sha256")
	.update(
		JSON.stringify([
			input.org,
			input.loomWorkspace,
			input.loomVideo,
			input.size,
			input.checksum,
		]),
	)
	.digest("base64url")
	.slice(0, 15);
const ownerId = "original-owner";
const video = { id: videoId, ownerId, public: false };

function setInventory(rows: unknown[]) {
	const select = vi.fn();
	for (const result of [[{ id: input.org, ownerId, name: "Planera" }], rows]) {
		select.mockReturnValueOnce({
			from: () => ({
				where: () => ({
					limit: () =>
						Object.assign(Promise.resolve(result), { for: () => result }),
				}),
				leftJoin: () => ({
					leftJoin: () => ({ where: () => ({ limit: () => result }) }),
				}),
			}),
		});
	}
	mocks.transaction.mockImplementation((run) => run({ select }));
}

beforeEach(() => {
	vi.resetAllMocks();
	mocks.member.mockResolvedValue({ userId: ownerId, email: input.email });
});

describe("staged Loom import status", () => {
	it.each(["status", "preview", "prepare", "complete"] as const)(
		"recognizes a finished recording during %s after the workflow deletes the upload row",
		async (action) => {
			setInventory([{ video, upload: null }]);
			await expect(
				stagedLoomImport({ ...input, action }),
			).resolves.toMatchObject({
				status: "complete",
				videoId,
			});
			expect(mocks.start).not.toHaveBeenCalled();
		},
	);

	it("distinguishes a new recording from a completed recording", async () => {
		setInventory([]);
		await expect(
			stagedLoomImport({ ...input, action: "status" }),
		).resolves.toMatchObject({
			status: "unregistered",
		});
	});

	it("rejects a completed recording assigned to another owner", async () => {
		setInventory([
			{ video: { ...video, ownerId: "another-owner" }, upload: null },
		]);
		await expect(
			stagedLoomImport({ ...input, action: "status" }),
		).rejects.toThrow("conflicting Cap import");
	});

	it("rejects a completed import for different staged media", async () => {
		setInventory([{ video, upload: null }]);
		await expect(
			stagedLoomImport({ ...input, action: "status", checksum: "BBBBBB==" }),
		).rejects.toThrow("conflicting Cap import");
	});
});
