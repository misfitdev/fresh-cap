import "server-only";

import { db } from "@cap/database";
import { videoViewerEmails } from "@cap/database/fresh-schema";
import { serverEnv } from "@cap/env";
import { Organisation } from "@cap/web-domain";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";

const tabName = "Video leads";

const tokenResponse = z.object({ access_token: z.string() });
const sheetResponse = z.object({
	sheets: z.array(
		z.object({
			properties: z.object({
				sheetId: z.number(),
				title: z.string(),
				gridProperties: z.object({ rowCount: z.number() }).optional(),
			}),
		}),
	),
});

export async function syncVideoViewerEmails() {
	const {
		VIEWER_EMAIL_SHEET_ID: sheetId,
		VIEWER_EMAIL_SHEET_ORG_ID: orgId,
		VIEWER_EMAIL_SHEET_CLIENT_ID: clientId,
		VIEWER_EMAIL_SHEET_CLIENT_SECRET: clientSecret,
		VIEWER_EMAIL_SHEET_REFRESH_TOKEN: refreshToken,
	} = serverEnv();
	if (!sheetId || !orgId || !clientId || !clientSecret || !refreshToken)
		return { configured: false, synced: 0 };

	const leads = await db()
		.select()
		.from(videoViewerEmails)
		.where(
			and(
				eq(videoViewerEmails.orgId, Organisation.OrganisationId.make(orgId)),
				isNull(videoViewerEmails.syncedAt),
			),
		)
		.orderBy(asc(videoViewerEmails.id))
		.limit(200);

	if (!leads.length) return { configured: true, synced: 0 };

	const auth = await fetch("https://oauth2.googleapis.com/token", {
		method: "POST",
		body: new URLSearchParams({
			client_id: clientId,
			client_secret: clientSecret,
			refresh_token: refreshToken,
			grant_type: "refresh_token",
		}),
		signal: AbortSignal.timeout(10_000),
	});
	if (!auth.ok) throw new Error(`Sheets OAuth request failed (${auth.status})`);
	const { access_token } = tokenResponse.parse(await auth.json());

	const sheetRequest = async (path: string, body?: unknown) => {
		const response = await fetch(
			`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}${path}`,
			{
				method: body ? "POST" : "GET",
				headers: {
					Authorization: `Bearer ${access_token}`,
					...(body ? { "Content-Type": "application/json" } : {}),
				},
				body: body ? JSON.stringify(body) : undefined,
				signal: AbortSignal.timeout(10_000),
			},
		);
		if (!response.ok)
			throw new Error(`Sheets request failed (${response.status})`);
		return response;
	};

	const metadata = await sheetRequest(
		"?fields=sheets(properties(sheetId,title,gridProperties(rowCount)))",
	);
	const { sheets } = sheetResponse.parse(await metadata.json());
	const tab = sheets.find(
		({ properties }) => properties.title === tabName,
	)?.properties;
	if (!tab?.gridProperties) throw new Error("Missing Video leads sheet tab");

	const requiredRows = Math.max(...leads.map(({ id }) => id + 1));
	const additionalRows = requiredRows - tab.gridProperties.rowCount;
	if (additionalRows > 0) {
		await sheetRequest(":batchUpdate", {
			requests: [
				{
					appendDimension: {
						sheetId: tab.sheetId,
						dimension: "ROWS",
						length: additionalRows,
					},
				},
			],
		});
	}

	await sheetRequest("/values:batchUpdate", {
		valueInputOption: "RAW",
		data: [
			{
				range: `'${tabName}'!A1:C1`,
				values: [["Video", "Email", "First unlocked (UTC)"]],
			},
			...leads.map((lead) => ({
				range: `'${tabName}'!A${lead.id + 1}:C${lead.id + 1}`,
				values: [
					[lead.videoTitle, lead.email, lead.firstUnlockedAt.toISOString()],
				],
			})),
		],
	});

	await db()
		.update(videoViewerEmails)
		.set({ syncedAt: new Date() })
		.where(
			inArray(
				videoViewerEmails.id,
				leads.map(({ id }) => id),
			),
		);
	return { configured: true, synced: leads.length };
}
