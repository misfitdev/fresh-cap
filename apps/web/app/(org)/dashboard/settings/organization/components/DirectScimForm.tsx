"use client";

import { Button, Input } from "@cap/ui";
import type { Organisation } from "@cap/web-domain";
import { useActionState, useId, useState } from "react";
import { saveDirectScimSettings } from "@/actions/organization/direct-scim";

export function DirectScimForm({
	organizationId,
	endpoint,
	configured,
	domains,
}: {
	organizationId: Organisation.OrganisationId;
	endpoint: string;
	configured: boolean;
	domains: string;
}) {
	const [state, action, pending] = useActionState(
		saveDirectScimSettings.bind(null, organizationId),
		{},
	);
	const formId = useId();
	const [allowedDomains, setAllowedDomains] = useState(domains);
	const rotate = configured || Boolean(state.token);

	return (
		<form action={action} className="mt-5 grid max-w-2xl gap-3">
			<label
				htmlFor={`${formId}-endpoint`}
				className="grid gap-1.5 text-sm text-gray-12"
			>
				SCIM endpoint
				<Input id={`${formId}-endpoint`} value={endpoint} readOnly />
			</label>
			<label
				htmlFor={`${formId}-domains`}
				className="grid gap-1.5 text-sm text-gray-12"
			>
				Allowed email domains
				<Input
					id={`${formId}-domains`}
					name="domains"
					value={allowedDomains}
					onChange={(event) => setAllowedDomains(event.target.value)}
					maxLength={2048}
					required
				/>
			</label>
			<input
				type="hidden"
				name="intent"
				value={rotate ? "rotate" : "generate"}
			/>
			{rotate && (
				<p className="text-sm text-gray-11">
					Rotating the token invalidates the previous one.
				</p>
			)}
			<div>
				<Button type="submit" disabled={pending}>
					{rotate ? "Rotate token" : "Generate token"}
				</Button>
			</div>
			{state.token && (
				<label
					htmlFor={`${formId}-token`}
					className="grid gap-1.5 text-sm text-gray-12"
				>
					Copy this token before leaving this page
					<Input
						id={`${formId}-token`}
						value={state.token}
						readOnly
						autoComplete="off"
					/>
				</label>
			)}
			{state.error && (
				<output className="text-sm text-red-11">{state.error}</output>
			)}
		</form>
	);
}
