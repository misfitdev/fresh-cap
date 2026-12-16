import { samlConfiguration } from "@cap/database/auth/saml-login";
import { getCurrentUser } from "@cap/database/auth/session";
import { serverEnv } from "@cap/env";
import { faArrowLeft } from "@fortawesome/free-solid-svg-icons/faArrowLeft";
import Link from "next/link";
import { redirect } from "next/navigation";
import { FontAwesomeIcon } from "@/components/FontAwesomeIcon";
import { getSafeNextPath } from "../safe-next";
import { LoginForm } from "./form";
import { SamlLoginForm } from "./saml-form";

export const dynamic = "force-dynamic";

export default async function LoginPage(props: {
	searchParams: Promise<{
		next?: string | string[];
		organizationId?: string | string[];
		connection_id?: string | string[];
		mobileProvider?: string | string[];
		email?: string | string[];
		saml?: string | string[];
		sso?: string | string[];
		error?: string | string[];
	}>;
}) {
	const [searchParams, session] = await Promise.all([
		props.searchParams,
		getCurrentUser(),
	]);
	const [
		organizationId,
		connectionId,
		mobileProvider,
		sso,
		saml,
		error,
		email,
	] = [
		searchParams.organizationId,
		searchParams.connection_id,
		searchParams.mobileProvider,
		searchParams.sso,
		searchParams.saml,
		searchParams.error,
		searchParams.email,
	].map((value) => (Array.isArray(value) ? value[0] : value));
	const isSsoEntry = Boolean(
		organizationId ||
			connectionId ||
			mobileProvider === "workos" ||
			sso === "1" ||
			saml === "1" ||
			error === "SsoSessionExpired" ||
			error === "SsoSignInFailed" ||
			error === "SsoMissingProfileAttributes" ||
			error === "profile_not_allowed_outside_organization" ||
			error === "signin_consent_denied",
	);

	const next = getSafeNextPath(searchParams.next, serverEnv().WEB_URL);
	if (session && !isSsoEntry && error !== "SignupBlocked") redirect(next);
	const samlEnabled = Boolean(await samlConfiguration());

	return (
		<div className="flex relative justify-center items-center w-full h-screen bg-gray-2">
			<div className="flex absolute top-10 left-10 gap-2 justify-center items-center transition-opacity hover:opacity-75">
				<FontAwesomeIcon
					className="opacity-75 size-3 text-gray-12"
					icon={faArrowLeft}
				/>
				<Link className="text-gray-12" href="/">
					Home
				</Link>
			</div>
			{samlEnabled ? (
				<SamlLoginForm
					next={next}
					email={email}
					error={error}
					complete={saml === "1"}
				/>
			) : (
				<LoginForm />
			)}
		</div>
	);
}
