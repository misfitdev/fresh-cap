import { createHash, randomBytes } from "node:crypto";
import { db } from "@cap/database";
import { nanoId } from "@cap/database/helpers";
import {
	integrationInstallations,
	organizationMembers,
	organizations,
	slackNotificationLinks,
} from "@cap/database/schema";
import { buildEnv } from "@cap/env";
import type { Organisation, User } from "@cap/web-domain";
import { and, eq, gt, isNotNull, isNull, or } from "drizzle-orm";
import { slackSupportsNotifications } from "./client";

export type SlackNotificationLinkOwner = {
	userId: User.UserId;
	organizationId: Organisation.OrganisationId;
};

const codeHash = (code: string) =>
	createHash("sha256").update(code).digest("hex");
const linkScope = ({ userId, organizationId }: SlackNotificationLinkOwner) =>
	and(
		eq(slackNotificationLinks.userId, userId),
		eq(slackNotificationLinks.organizationId, organizationId),
	);
const memberScope = ({ userId, organizationId }: SlackNotificationLinkOwner) =>
	and(
		eq(organizations.id, organizationId),
		isNull(organizations.tombstoneAt),
		or(
			eq(organizations.ownerId, userId),
			eq(organizationMembers.userId, userId),
		),
	);

export async function slackNotificationSettings(
	owner: SlackNotificationLinkOwner,
) {
	if (buildEnv.NEXT_PUBLIC_IS_CAP === "true") return null;
	const installations = await db()
		.select({
			id: integrationInstallations.id,
			name: integrationInstallations.displayName,
			metadata: integrationInstallations.metadata,
			linkedAt: slackNotificationLinks.linkedAt,
		})
		.from(integrationInstallations)
		.innerJoin(
			organizations,
			eq(organizations.id, integrationInstallations.organizationId),
		)
		.leftJoin(
			organizationMembers,
			and(
				eq(organizationMembers.organizationId, organizations.id),
				eq(organizationMembers.userId, owner.userId),
			),
		)
		.leftJoin(
			slackNotificationLinks,
			and(
				eq(slackNotificationLinks.installationId, integrationInstallations.id),
				linkScope(owner),
			),
		)
		.where(
			and(eq(integrationInstallations.provider, "slack"), memberScope(owner)),
		);

	return {
		installations: installations
			.filter((row) => slackSupportsNotifications(row.metadata))
			.map(({ id, name, linkedAt }) => ({
				id,
				name,
				connected: linkedAt !== null,
			})),
	};
}

export async function getSlackNotificationDestination(
	owner: SlackNotificationLinkOwner,
) {
	if (buildEnv.NEXT_PUBLIC_IS_CAP === "true") return null;
	const [destination] = await db()
		.select({
			slackUserId: slackNotificationLinks.slackUserId,
			encryptedCredentials: integrationInstallations.encryptedCredentials,
			metadata: integrationInstallations.metadata,
		})
		.from(slackNotificationLinks)
		.innerJoin(
			integrationInstallations,
			and(
				eq(integrationInstallations.id, slackNotificationLinks.installationId),
				eq(
					integrationInstallations.organizationId,
					slackNotificationLinks.organizationId,
				),
				eq(integrationInstallations.provider, "slack"),
			),
		)
		.innerJoin(
			organizations,
			eq(organizations.id, slackNotificationLinks.organizationId),
		)
		.leftJoin(
			organizationMembers,
			and(
				eq(organizationMembers.organizationId, organizations.id),
				eq(organizationMembers.userId, owner.userId),
			),
		)
		.where(
			and(
				linkScope(owner),
				memberScope(owner),
				isNotNull(slackNotificationLinks.linkedAt),
			),
		)
		.limit(1);

	if (
		!destination?.slackUserId ||
		!slackSupportsNotifications(destination.metadata)
	)
		return null;
	return {
		slackUserId: destination.slackUserId,
		encryptedCredentials: destination.encryptedCredentials,
	};
}

export async function createSlackNotificationLink(
	owner: SlackNotificationLinkOwner,
	installationId: string,
) {
	const settings = await slackNotificationSettings(owner);
	if (!settings?.installations.some(({ id }) => id === installationId)) {
		throw new Error("Choose a connected Slack workspace.");
	}
	const code = randomBytes(18).toString("base64url");
	const link = {
		installationId,
		linkCodeHash: codeHash(code),
		linkCodeExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
	};
	await db().transaction(async (tx) => {
		const [existing] = await tx
			.select()
			.from(slackNotificationLinks)
			.where(linkScope(owner))
			.limit(1)
			.for("update");
		if (
			existing?.linkedAt &&
			settings.installations.some(({ id }) => id === existing.installationId)
		) {
			throw new Error("Disconnect before linking another Slack account.");
		}
		if (existing) {
			await tx
				.update(slackNotificationLinks)
				.set({ ...link, linkedAt: null, slackUserId: null })
				.where(eq(slackNotificationLinks.id, existing.id));
		} else {
			await tx
				.insert(slackNotificationLinks)
				.values({ ...owner, ...link, id: nanoId() });
		}
	});
	return code;
}

export async function unlinkSlackNotifications(
	owner: SlackNotificationLinkOwner,
) {
	await db().delete(slackNotificationLinks).where(linkScope(owner));
}

export async function acceptSlackNotificationLink(input: {
	code: string;
	teamId: string;
	slackUserId: string;
}) {
	if (buildEnv.NEXT_PUBLIC_IS_CAP === "true" || !/^[\w-]{24}$/.test(input.code))
		return false;
	const scope = and(
		eq(slackNotificationLinks.linkCodeHash, codeHash(input.code)),
		gt(slackNotificationLinks.linkCodeExpiresAt, new Date()),
		isNull(slackNotificationLinks.linkedAt),
	);
	return db().transaction(async (tx) => {
		const [candidate] = await tx
			.select()
			.from(slackNotificationLinks)
			.where(scope)
			.limit(1)
			.for("update");
		if (!candidate) return false;
		const [installation] = await tx
			.select({ metadata: integrationInstallations.metadata })
			.from(integrationInstallations)
			.innerJoin(
				organizations,
				eq(organizations.id, integrationInstallations.organizationId),
			)
			.leftJoin(
				organizationMembers,
				and(
					eq(organizationMembers.organizationId, organizations.id),
					eq(organizationMembers.userId, candidate.userId),
				),
			)
			.where(
				and(
					eq(integrationInstallations.id, candidate.installationId),
					eq(integrationInstallations.provider, "slack"),
					eq(integrationInstallations.externalId, input.teamId),
					memberScope(candidate),
				),
			)
			.limit(1);
		if (!installation || !slackSupportsNotifications(installation.metadata))
			return false;

		const [taken] = await tx
			.select({ id: slackNotificationLinks.id })
			.from(slackNotificationLinks)
			.where(
				and(
					eq(slackNotificationLinks.installationId, candidate.installationId),
					eq(slackNotificationLinks.slackUserId, input.slackUserId),
				),
			)
			.limit(1);
		if (taken) return false;

		await tx
			.update(slackNotificationLinks)
			.set({
				slackUserId: input.slackUserId,
				linkedAt: new Date(),
				linkCodeHash: null,
				linkCodeExpiresAt: null,
			})
			.where(eq(slackNotificationLinks.id, candidate.id));
		return true;
	});
}
