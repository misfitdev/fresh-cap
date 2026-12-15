import { afterEach, expect, it, vi } from "vitest";
import { syncVideoViewerEmails } from "@/lib/video-viewer-email-sheet";

const mocks = vi.hoisted(() => ({ markSynced: vi.fn(async () => {}) }));

vi.mock("server-only", () => ({}));
vi.mock("@cap/env", () => ({
	serverEnv: () => ({
		VIEWER_EMAIL_SHEET_ID: "spreadsheet",
		VIEWER_EMAIL_SHEET_ORG_ID: "organization",
		VIEWER_EMAIL_SHEET_CLIENT_ID: "client",
		VIEWER_EMAIL_SHEET_CLIENT_SECRET: "secret",
		VIEWER_EMAIL_SHEET_REFRESH_TOKEN: "refresh",
	}),
}));
vi.mock("@cap/database", () => ({
	db: () => ({
		select: () => ({
			from: () => ({
				where: () => ({
					orderBy: () => ({
						limit: async () => [
							{
								id: 4,
								videoTitle: "=Fixture title",
								email: "viewer@example.com",
								firstUnlockedAt: new Date("2026-12-14T20:00:00.000Z"),
							},
						],
					}),
				}),
			}),
		}),
		update: () => ({ set: () => ({ where: mocks.markSynced }) }),
	}),
}));

afterEach(() => vi.unstubAllGlobals());

it("retries at the same sheet row and marks the lead only after Google accepts the write", async () => {
	const writes: unknown[] = [];
	vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
		if (url.startsWith("https://oauth2.googleapis.com/"))
			return Response.json({ access_token: "fixture" });
		if (url.includes("?fields="))
			return Response.json({
				sheets: [
					{
						properties: {
							sheetId: 3,
							title: "Video leads",
							gridProperties: { rowCount: 100 },
						},
					},
				],
			});
		if (!url.endsWith("/values:batchUpdate") || typeof init?.body !== "string")
			throw new Error("Unexpected Sheets request");
		writes.push(JSON.parse(init.body));
		return new Response(null, { status: writes.length === 1 ? 503 : 200 });
	});

	await expect(syncVideoViewerEmails()).rejects.toThrow(
		"Sheets request failed (503)",
	);
	expect(mocks.markSynced).not.toHaveBeenCalled();
	await expect(syncVideoViewerEmails()).resolves.toEqual({
		configured: true,
		synced: 1,
	});
	expect(mocks.markSynced).toHaveBeenCalledOnce();
	expect(writes[1]).toEqual(writes[0]);
	expect(writes[0]).toMatchObject({
		valueInputOption: "RAW",
		data: [
			{ range: "'Video leads'!A1:C1" },
			{
				range: "'Video leads'!A5:C5",
				values: [
					["=Fixture title", "viewer@example.com", "2026-12-14T20:00:00.000Z"],
				],
			},
		],
	});
});
