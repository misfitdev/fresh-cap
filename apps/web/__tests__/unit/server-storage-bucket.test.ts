import { afterEach, expect, it, vi } from "vitest";
import { getServerStorageBucket } from "@/lib/server-storage-bucket";

vi.mock("@cap/env", () => ({
	serverEnv: () => ({
		CAP_AWS_BUCKET: process.env.CAP_AWS_BUCKET,
		CAP_AWS_REGION: "us-east-1",
		CAP_AWS_ACCESS_KEY: "private-access-key",
		CAP_AWS_SECRET_KEY: "private-secret-key",
		S3_PUBLIC_ENDPOINT:
			"https://user:pass@storage.googleapis.com/path?key=secret",
	}),
}));

afterEach(() => vi.unstubAllEnvs());

it("returns only display details for a self-hosted bucket", () => {
	vi.stubEnv("NEXT_PUBLIC_IS_CAP", "false");
	vi.stubEnv("CAP_AWS_BUCKET", "planera-recordings");

	expect(getServerStorageBucket()).toEqual({
		bucketName: "planera-recordings",
		region: "us-east-1",
		endpoint: "https://storage.googleapis.com",
	});
});

it("omits a blank server bucket", () => {
	vi.stubEnv("NEXT_PUBLIC_IS_CAP", "false");
	vi.stubEnv("CAP_AWS_BUCKET", " ");

	expect(getServerStorageBucket()).toBeNull();
});

it("omits the hosted service's server bucket", () => {
	vi.stubEnv("NEXT_PUBLIC_IS_CAP", "true");
	vi.stubEnv("CAP_AWS_BUCKET", "hosted-recordings");

	expect(getServerStorageBucket()).toBeNull();
});
