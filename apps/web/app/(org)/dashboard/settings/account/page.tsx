import { isEmailManagedByOrganization } from "@cap/database/auth/email-change";
import { managedProfileOrganization } from "@cap/database/auth/managed-profile";
import { samlConfiguration } from "@cap/database/auth/saml-login";
import { getCurrentUser } from "@cap/database/auth/session";
import type { Metadata } from "next";
import { listMyPasskeys } from "@/actions/auth/passkeys";
import { CliApiKeys } from "./components/CliApiKeys";
import { Passkeys } from "./components/Passkeys";
import { Settings } from "./Settings";
import { listCliApiKeys } from "./server";

export const metadata: Metadata = {
	title: "Settings — Fresh Cap",
};

export default async function SettingsPage() {
	// A failed key query must not 500 the whole settings page, but it also must not render as
	// an empty list, which would hide still-active keys the user may need to revoke.
	const [cliApiKeys, passkeys, user] = await Promise.all([
		listCliApiKeys().catch(() => null),
		listMyPasskeys().catch(() => null),
		getCurrentUser(),
	]);
	const [managedOrganization, emailManaged, saml] = user
		? await Promise.all([
				managedProfileOrganization(user.id),
				isEmailManagedByOrganization(user).catch(() => true),
				samlConfiguration(),
			])
		: ([null, true, null] as const);
	return (
		<div className="flex flex-col gap-10 mx-auto w-full max-w-4xl">
			<Settings
				canUsePasskey={(passkeys ?? []).some(
					(passkey) => passkey.confirmsIdentity,
				)}
				emailManaged={Boolean(managedOrganization) || emailManaged}
				managedOrganization={managedOrganization}
			/>
			{user && (
				<Passkeys
					email={user.email}
					stepUpOnly={Boolean(saml)}
					initialPasskeys={passkeys ?? []}
					loadFailed={passkeys === null}
				/>
			)}
			<CliApiKeys
				initialKeys={cliApiKeys ?? []}
				loadFailed={cliApiKeys === null}
			/>
		</div>
	);
}
