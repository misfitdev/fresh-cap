import { serverEnv } from "@cap/env";

export const serverManagedBucketMessage =
	"This bucket is managed in the server configuration.";

export function getServerStorageBucket() {
	if (process.env.NEXT_PUBLIC_IS_CAP === "true") return null;
	const env = serverEnv();
	const bucketName = env.CAP_AWS_BUCKET?.trim();
	if (!bucketName) return null;
	const endpoint = env.S3_PUBLIC_ENDPOINT || env.S3_INTERNAL_ENDPOINT;
	return {
		bucketName,
		region: env.CAP_AWS_REGION,
		endpoint: endpoint ? (URL.parse(endpoint)?.origin ?? null) : null,
	};
}
