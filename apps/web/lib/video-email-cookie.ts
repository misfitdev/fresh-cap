import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";
import { serverSecrets } from "@cap/database/server-secrets";
import { cookies } from "next/headers";
import { z } from "zod";

const name = "cap-video-link";
const lifetime = 30 * 24 * 60 * 60;
const unlocks = z.array(z.tuple([z.string(), z.string(), z.number()])).max(20);

const sign = (payload: string, key: Parameters<typeof createHmac>[1]) =>
	createHmac("sha256", key).update(payload).digest();

export async function getVideoEmailUnlocks(): Promise<z.infer<typeof unlocks>> {
	const value = (await cookies()).get(name)?.value;
	if (!value) return [];

	const [payload, signature, extra] = value.split(".");
	if (!payload || !signature || extra !== undefined) return [];
	const actual = Buffer.from(signature, "base64url");
	if (
		actual.length !== 32 ||
		!serverSecrets("video-email-cookie").verify.some((key) =>
			timingSafeEqual(actual, sign(payload, key)),
		)
	)
		return [];

	try {
		const result = unlocks.safeParse(
			JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
		);
		return result.success
			? result.data.filter(([, , expiresAt]) => expiresAt > Date.now())
			: [];
	} catch {
		return [];
	}
}

export async function setVideoEmailUnlock(videoId: string, version: string) {
	const entries = (await getVideoEmailUnlocks()).filter(
		([id]) => id !== videoId,
	);
	const payload = Buffer.from(
		JSON.stringify([
			...entries.slice(-19),
			[videoId, version, Date.now() + lifetime * 1000],
		]),
	).toString("base64url");
	const signature = sign(payload, serverSecrets("video-email-cookie").sign);
	(await cookies()).set(name, `${payload}.${signature.toString("base64url")}`, {
		httpOnly: true,
		secure: process.env.NODE_ENV === "production",
		sameSite: "lax",
		path: "/",
		maxAge: lifetime,
	});
}
