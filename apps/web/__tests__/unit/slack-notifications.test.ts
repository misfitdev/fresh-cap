import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setSlackNotificationTest } from "@/actions/notifications/slack";
import { createNotification } from "@/lib/Notification";
import { SLACK_DM_SCOPES } from "@/lib/slack/client";
import { slackNotificationWorkflow } from "@/workflows/slack-notification";

const mocks = vi.hoisted(() => ({
	currentUser: vi.fn(),
	query: vi.fn(),
	start: vi.fn(),
	push: vi.fn(),
	email: vi.fn(),
	fetch: vi.fn<typeof fetch>(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@cap/database", async () => {
	const { drizzle } = await import("drizzle-orm/mysql-proxy");
	const client = drizzle(mocks.query);
	return { db: () => client };
});
vi.mock("@cap/database/auth/session", () => ({
	getCurrentUser: mocks.currentUser,
}));
vi.mock("@cap/database/crypto", () => ({
	decrypt: async () => JSON.stringify({ accessToken: "synthetic-token" }),
}));
vi.mock("@cap/database/emails/config", () => ({ sendEmail: mocks.email }));
vi.mock("@cap/env", () => ({
	buildEnv: { NEXT_PUBLIC_IS_CAP: "false" },
	serverEnv: () => ({ WEB_URL: "https://cap.example.com" }),
}));
vi.mock("@/lib/mobile-push", () => ({ queueNotificationPush: mocks.push }));
vi.mock("workflow/api", () => ({ start: mocks.start }));

const now = Date.parse("2026-01-02T12:05:00Z");
const linkedAt = "2026-01-02 12:00:00";
const metadata = { scopes: SLACK_DM_SCOPES };
const linkedAccount = ["installation", "Workspace", metadata, "link", linkedAt];
const testMode = {
	linkId: "link",
	linkedAt: Date.parse(`${linkedAt}+0000`),
	expiresAt: now + 10 * 60_000,
};
const commentsEnabled = {
	pauseComments: false,
	pauseReplies: false,
	pauseViews: false,
	pauseReactions: false,
};

beforeEach(() => {
	vi.spyOn(Date, "now").mockReturnValue(now);
	vi.stubGlobal("fetch", mocks.fetch);
	mocks.query.mockRejectedValue(new Error("Unexpected query"));
	mocks.fetch.mockRejectedValue(new Error("Unexpected Slack request"));
	mocks.currentUser.mockResolvedValue({
		id: "owner",
		activeOrganizationId: "workspace",
	});
});

afterEach(() => vi.unstubAllGlobals());

describe("Slack notification test settings", () => {
	it.each([true, false])(
		"sets test mode to %s for the linked account",
		async (enabled) => {
			mocks.query
				.mockResolvedValueOnce({ rows: [linkedAccount] })
				.mockResolvedValueOnce({ rows: [{ affectedRows: 1 }] });

			await expect(setSlackNotificationTest(enabled)).resolves.toEqual({
				success: true,
			});
			const [query, parameters] = mocks.query.mock.calls[1] ?? [];
			expect(query).toContain(
				"update `users` set `preferences` = JSON_MERGE_PATCH",
			);
			expect(parameters).toEqual([
				JSON.stringify({ slackNotificationTest: enabled ? testMode : null }),
				"owner",
				"workspace",
			]);
			expect(mocks.fetch).not.toHaveBeenCalled();
		},
	);

	it("requires a signed-in user and a linked Slack account", async () => {
		mocks.currentUser.mockResolvedValueOnce(null);
		await expect(setSlackNotificationTest(true)).rejects.toThrow();
		expect(mocks.query).not.toHaveBeenCalled();

		mocks.query.mockResolvedValueOnce({ rows: [] });
		await expect(setSlackNotificationTest(true)).resolves.toEqual({
			success: false,
			message: "Connect your Slack account first.",
		});
		expect(mocks.query).toHaveBeenCalledOnce();
	});
});

describe("Slack notification events", () => {
	it.each(["comment", "reaction"] as const)(
		"queues an owner's %s and delivers its Slack test notification",
		async (type) => {
			const event = {
				type,
				videoId: "video",
				authorId: "owner",
				comment: {
					id: "feedback",
					content: type === "comment" ? "Test" : "👍",
				},
			};
			const preferences = {
				notifications: commentsEnabled,
				slackNotificationTest: testMode,
			};
			const target = [
				type,
				event,
				"owner",
				"link",
				"U123",
				"encrypted-installation",
				metadata,
				preferences,
			];
			mocks.query
				.mockResolvedValueOnce({
					rows: [["video", "owner", "workspace", 0, null]],
				})
				.mockResolvedValueOnce({ rows: [["owner", "workspace", preferences]] })
				.mockResolvedValueOnce({ rows: [linkedAccount] })
				.mockResolvedValueOnce({ rows: [] })
				.mockResolvedValueOnce({ rows: [{ affectedRows: 1 }] })
				.mockResolvedValueOnce({ rows: [target] })
				.mockResolvedValueOnce({ rows: [target] })
				.mockResolvedValueOnce({ rows: [{ affectedRows: 1 }] });
			mocks.fetch
				.mockResolvedValueOnce(
					Response.json({ ok: true, channel: { id: "D123" } }),
				)
				.mockResolvedValueOnce(Response.json({ ok: true }));

			const result = await createNotification(event);
			if (!result) throw new Error("The event did not create a notification");
			const [insert, parameters] = mocks.query.mock.calls[4] ?? [];
			expect(insert).toContain("insert into `notifications`");
			expect(parameters).toEqual(
				expect.arrayContaining([result.notificationId, "owner", type, "video"]),
			);
			expect(mocks.start).toHaveBeenCalledExactlyOnceWith(
				slackNotificationWorkflow,
				[result.notificationId, "link"],
			);
			expect(mocks.email).not.toHaveBeenCalled();
			expect(mocks.push).not.toHaveBeenCalled();

			await expect(
				slackNotificationWorkflow(result.notificationId, "link"),
			).resolves.toBe("sent");
			expect(mocks.fetch).toHaveBeenNthCalledWith(
				1,
				"https://slack.com/api/conversations.open",
				expect.objectContaining({ body: JSON.stringify({ users: "U123" }) }),
			);
			const [url, request] = mocks.fetch.mock.calls[1] ?? [];
			expect(url).toBe("https://slack.com/api/chat.postMessage");
			expect(JSON.parse(String(request?.body))).toMatchObject({
				channel: "D123",
				text: expect.stringContaining(
					`Test · Someone ${type === "comment" ? "commented on" : "reacted to"} your Cap.`,
				),
			});
		},
	);

	it.each([
		{ name: "there is no test mode", test: undefined },
		{ name: "the test expired", test: { ...testMode, expiresAt: now } },
		{ name: "comments are paused", test: testMode, pauseComments: true },
		{ name: "the Cap is public", test: testMode, isPublic: 1 },
		{
			name: "the Cap is in another organization",
			test: testMode,
			orgId: "other-workspace",
		},
		{
			name: "the account was relinked",
			test: { ...testMode, linkedAt: testMode.linkedAt - 1000 },
		},
	])(
		"suppresses the owner's comment when $name",
		async ({ test, pauseComments, isPublic = 0, orgId = "workspace" }) => {
			mocks.query
				.mockResolvedValueOnce({
					rows: [["video", "owner", orgId, isPublic, null]],
				})
				.mockResolvedValueOnce({
					rows: [
						[
							"owner",
							"workspace",
							{
								notifications: { ...commentsEnabled, pauseComments },
								slackNotificationTest: test,
							},
						],
					],
				})
				.mockResolvedValueOnce({ rows: [linkedAccount] });

			await expect(
				createNotification({
					type: "comment",
					videoId: "video",
					authorId: "owner",
					comment: { id: "feedback", content: "Test" },
				}),
			).resolves.toBeUndefined();
			expect(mocks.start).not.toHaveBeenCalled();
			expect(
				mocks.query.mock.calls.every(([query]) => query.startsWith("select")),
			).toBe(true);
		},
	);
});
