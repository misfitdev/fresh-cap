"use client";

import type { SamlProviderSettings } from "@cap/database/auth/saml-login";
import { Button, Input } from "@cap/ui";
import { useActionState, useId, useState } from "react";
import { saveDirectSamlSettings } from "@/actions/organization/direct-saml";

export function DirectSamlForm({
	settings,
	origin,
	secure,
}: {
	settings: SamlProviderSettings | null;
	origin: string;
	secure: boolean;
}) {
	const formId = useId();
	const [values, setValues] = useState(
		settings ?? {
			entryPoint: "",
			idpIssuer: "",
			idpCert: "",
			emailAttribute: "email",
		},
	);
	const [state, action, pending] = useActionState(saveDirectSamlSettings, {
		status: "idle",
	});
	return (
		<form action={action} className="mt-5 grid gap-4 max-w-2xl">
			<p className="text-[13px] leading-5 text-gray-11">
				{secure
					? "Use these values in your identity provider, then enter its settings below."
					: "You can save the provider settings now. Serve Fresh Cap over HTTPS before using SAML sign-in."}
			</p>
			<div className="grid gap-3 sm:grid-cols-2">
				<label
					htmlFor={`${formId}-saml-sp-entity`}
					className="grid gap-1.5 text-sm text-gray-12"
				>
					Fresh Cap entity ID
					<Input
						id={`${formId}-saml-sp-entity`}
						readOnly
						value={`${origin}/api/auth/saml/metadata`}
						className="w-full"
					/>
				</label>
				<label
					htmlFor={`${formId}-saml-acs`}
					className="grid gap-1.5 text-sm text-gray-12"
				>
					Assertion consumer URL
					<Input
						id={`${formId}-saml-acs`}
						readOnly
						value={`${origin}/api/auth/saml/acs`}
						className="w-full"
					/>
				</label>
			</div>
			<label
				htmlFor={`${formId}-saml-idp-url`}
				className="grid gap-1.5 text-sm text-gray-12"
			>
				Identity provider sign-in URL
				<Input
					id={`${formId}-saml-idp-url`}
					type="url"
					name="entryPoint"
					value={values.entryPoint}
					onChange={(event) =>
						setValues({ ...values, entryPoint: event.target.value })
					}
					required
					maxLength={2048}
					className="w-full"
				/>
			</label>
			<label
				htmlFor={`${formId}-saml-idp-entity`}
				className="grid gap-1.5 text-sm text-gray-12"
			>
				Identity provider entity ID
				<Input
					id={`${formId}-saml-idp-entity`}
					name="idpIssuer"
					value={values.idpIssuer}
					onChange={(event) =>
						setValues({ ...values, idpIssuer: event.target.value })
					}
					required
					maxLength={2048}
					className="w-full"
				/>
			</label>
			<label
				htmlFor={`${formId}-saml-cert`}
				className="grid gap-1.5 text-sm text-gray-12"
			>
				Signing certificate (PEM)
				<textarea
					id={`${formId}-saml-cert`}
					name="idpCert"
					rows={5}
					value={values.idpCert}
					onChange={(event) =>
						setValues({ ...values, idpCert: event.target.value })
					}
					required
					maxLength={16384}
					spellCheck={false}
					className="w-full rounded-lg border border-gray-6 bg-gray-1 p-3 font-mono text-sm text-gray-12 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-9"
				/>
			</label>
			<label
				htmlFor={`${formId}-saml-email`}
				className="grid gap-1.5 text-sm text-gray-12"
			>
				Email attribute
				<Input
					id={`${formId}-saml-email`}
					name="emailAttribute"
					value={values.emailAttribute}
					onChange={(event) =>
						setValues({ ...values, emailAttribute: event.target.value })
					}
					required
					maxLength={255}
					className="w-full"
				/>
			</label>
			<div className="grid gap-3 sm:grid-cols-2">
				<label
					className="grid gap-1.5 text-sm text-gray-12"
					htmlFor={`${formId}-firstNameAttribute`}
				>
					First name attribute
					<Input
						id={`${formId}-firstNameAttribute`}
						name="firstNameAttribute"
						defaultValue={settings?.firstNameAttribute}
						maxLength={255}
					/>
				</label>
				<label
					className="grid gap-1.5 text-sm text-gray-12"
					htmlFor={`${formId}-lastNameAttribute`}
				>
					Last name attribute
					<Input
						id={`${formId}-lastNameAttribute`}
						name="lastNameAttribute"
						defaultValue={settings?.lastNameAttribute}
						maxLength={255}
					/>
				</label>
			</div>
			<fieldset className="grid gap-3">
				<legend className="mb-2 text-sm font-medium text-gray-12">
					Group mapping
				</legend>
				<p className="text-[13px] leading-5 text-gray-11">
					At sign-in, a matching group grants Admin. Other members get Member.
					The organization owner keeps their role. Clear both fields to restore
					roles assigned in Fresh Cap.
				</p>
				<label
					className="grid gap-1.5 text-sm text-gray-12"
					htmlFor={`${formId}-groupAttribute`}
				>
					Groups attribute
					<Input
						id={`${formId}-groupAttribute`}
						name="groupAttribute"
						defaultValue={settings?.groupMapping?.attribute}
						maxLength={255}
					/>
				</label>
				<label className="grid gap-1.5 text-sm text-gray-12">
					Administrator groups (one exact group value per line)
					<textarea
						name="adminGroups"
						defaultValue={settings?.groupMapping?.adminGroups.join("\n")}
						rows={3}
						maxLength={12800}
						spellCheck={false}
						className="w-full rounded-lg border border-gray-6 bg-gray-1 p-3 text-sm text-gray-12 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-9"
					/>
				</label>
			</fieldset>
			<div className="flex flex-wrap items-center gap-3">
				<Button type="submit" disabled={pending}>
					{pending ? "Saving…" : "Save SAML settings"}
				</Button>
				{state.message && (
					<output
						className={
							state.status === "error"
								? "text-sm text-red-11"
								: "text-sm text-gray-11"
						}
					>
						{state.message}
					</output>
				)}
			</div>
		</form>
	);
}
