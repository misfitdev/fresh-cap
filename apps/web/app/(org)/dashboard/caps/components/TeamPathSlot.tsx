import { getCurrentUser } from "@cap/database/auth/session";
import { buildEnv } from "@cap/env";
import { findTeamPathOffer, teamPathSnoozed } from "@/lib/team-path";
import { findDiscoverableWorkspaces } from "@/lib/workspace-discovery";
import { TeamPathCard } from "./TeamPathCard";
import { WorkspaceDiscoveryCard } from "./WorkspaceDiscoveryCard";

async function discoverableWorkspaces(
	user: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>,
) {
	try {
		return await findDiscoverableWorkspaces(user);
	} catch (error) {
		console.error("[workspace-discovery] Could not load workspaces", {
			error: error instanceof Error ? error.message : String(error),
		});
		return [];
	}
}

export async function TeamPathSlot() {
	const user = await getCurrentUser();
	if (!user || teamPathSnoozed(user.preferences)) return null;
	const workspaces = await discoverableWorkspaces(user);
	if (workspaces.length > 0)
		return <WorkspaceDiscoveryCard workspaces={workspaces} />;
	if (buildEnv.NEXT_PUBLIC_IS_CAP !== "true") return null;
	return <TeamPathCard offer={await findTeamPathOffer(user)} />;
}
