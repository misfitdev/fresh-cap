import { beforeEach, expect, it, vi } from "vitest";
import { sendSlackTestNotification } from "@/actions/notifications/slack";

const mocks = vi.hoisted(() => ({
	currentUser: vi.fn(),
	budget: vi.fn(),
	deliver: vi.fn(),
}));

vi.mock("@cap/database/auth/session", () => ({
	getCurrentUser: mocks.currentUser,
}));
vi.mock("@/lib/rate-limit", () => ({ consumeRollingBudget: mocks.budget }));
vi.mock("@/lib/slack/notification-delivery", () => ({
	deliverSlackTestNotification: mocks.deliver,
}));
vi.mock("@/lib/slack/notification-links", () => ({}));

beforeEach(() => {
	mocks.currentUser.mockResolvedValue({
		id: "signed-in-user",
		activeOrganizationId: "active-workspace",
	});
	mocks.budget.mockResolvedValue({ allowed: true, used: 1 });
	mocks.deliver.mockResolvedValue({ status: "sent" });
});

it("tests delivery to the signed-in user's link in the active workspace", async () => {
	await expect(sendSlackTestNotification()).resolves.toEqual({ success: true });
	expect(mocks.deliver).toHaveBeenCalledExactlyOnceWith({
		userId: "signed-in-user",
		organizationId: "active-workspace",
	});
});

it("refuses a test when signed out or rate limited", async () => {
	mocks.currentUser.mockResolvedValueOnce(null);
	await expect(sendSlackTestNotification()).rejects.toThrow();
	mocks.budget.mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 30 });
	await expect(sendSlackTestNotification()).resolves.toMatchObject({
		success: false,
	});
	expect(mocks.deliver).not.toHaveBeenCalled();
});

it("explains how to enable DMs when the Slack Messages tab is disabled", async () => {
	mocks.deliver.mockResolvedValueOnce({
		status: "failed",
		error: "messages_tab_disabled",
	});
	await expect(sendSlackTestNotification()).resolves.toEqual({
		success: false,
		message: "Enable Messages Tab under App Home in the Slack app settings.",
	});
});
