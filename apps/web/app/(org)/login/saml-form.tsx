"use client";

import { Button, Input, LogoBadge } from "@cap/ui";
import { useRouter } from "next/navigation";
import { signIn } from "next-auth/react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { requestEmailCode } from "../auth-email";
import { resolveSamlLogin } from "./saml-login-action";

export function SamlLoginForm({
	next,
	email: initialEmail,
	error,
	complete,
}: {
	next: string;
	email?: string;
	error?: string;
	complete: boolean;
}) {
	const router = useRouter();
	const emailId = useId();
	const started = useRef(false);
	const [email, setEmail] = useState(initialEmail ?? "");
	const [busy, setBusy] = useState(complete);
	const [message, setMessage] = useState(
		error
			? "Sign-in could not be completed. Try again or contact your administrator."
			: "",
	);

	useEffect(() => {
		if (!complete || started.current) return;
		started.current = true;
		void signIn("saml", { callbackUrl: next }).catch(() => {
			setMessage("Could not finish sign-in. Please try again.");
			setBusy(false);
		});
	}, [complete, next]);

	const submit = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (busy) return;
		const form = event.currentTarget;
		setBusy(true);
		setMessage("");
		let navigating = false;
		try {
			const method = await resolveSamlLogin(email);
			if (method === "saml") {
				form.submit();
				navigating = true;
			} else if (method === "email") {
				const normalizedEmail = await requestEmailCode({
					email,
					next,
					isSignup: false,
					authSurface: "login",
				});
				if (!normalizedEmail) return;
				const params = new URLSearchParams({
					email: normalizedEmail,
					next,
					lastSent: String(Date.now()),
				});
				router.push(`/verify-otp?${params}`);
				navigating = true;
			} else if (method === "invalid") {
				setMessage("Enter a valid email address.");
			} else if (method === "limited") {
				setMessage("Too many sign-in attempts. Try again in a minute.");
			} else {
				setMessage(
					"Sign-in is unavailable for this email. Contact your administrator.",
				);
			}
		} catch {
			setMessage("Could not start sign-in. Please try again.");
		} finally {
			if (!navigating) setBusy(false);
		}
	};

	return (
		<div className="w-[calc(100%-5%)] max-w-[432px] rounded-2xl border border-gray-5 bg-gray-3 p-7">
			<LogoBadge className="mx-auto size-12" />
			<h1 className="my-7 text-center text-2xl font-semibold text-gray-12">
				Sign in to Fresh Cap
			</h1>
			<form
				method="post"
				action="/api/auth/saml/start"
				onSubmit={submit}
				className="flex flex-col gap-3"
			>
				<label htmlFor={emailId} className="text-sm font-medium text-gray-12">
					Email address
				</label>
				<Input
					id={emailId}
					name="email"
					type="email"
					autoComplete="email"
					required
					value={email}
					readOnly={busy}
					onChange={(event) => setEmail(event.target.value)}
				/>
				<input type="hidden" name="next" value={next} />
				{message && (
					<p role="alert" className="text-sm text-red-11">
						{message}
					</p>
				)}
				<Button type="submit" variant="dark" disabled={busy} spinner={busy}>
					{busy ? "Signing in…" : "Continue"}
				</Button>
			</form>
		</div>
	);
}
