"use client";

import type { IntegrationApp } from "@cap/database/integration-app-credentials";
import { Button, Input } from "@cap/ui";
import type { Organisation } from "@cap/web-domain";
import { useActionState, useId } from "react";
import { saveIntegrationApp } from "@/actions/organization/integration-app";

export function IntegrationAppForm({
	app,
	organizationId,
	clientId,
	origin,
}: {
	app: IntegrationApp;
	organizationId: Organisation.OrganisationId;
	clientId: string | null;
	origin: string;
}) {
	const [state, action, pending] = useActionState(
		saveIntegrationApp.bind(null, app, organizationId),
		{},
	);
	const formId = useId();
	const slack = app === "slack";
	const redirectUrl = slack
		? `${origin}/api/integrations/slack/callback`
		: `${origin}/api/desktop/storage/google-drive/callback`;

	return (
		<details className="mb-4 border-b border-gray-4 pb-4" open={!clientId}>
			<summary className="cursor-pointer text-sm font-medium text-gray-12">
				OAuth app credentials
			</summary>
			<form action={action} className="mt-4 grid max-w-xl gap-3">
				<label className="grid gap-1.5 text-sm">
					Redirect URL
					<input
						className="rounded-md border border-gray-6 bg-gray-2 px-3 py-2 text-sm"
						value={redirectUrl}
						readOnly
					/>
				</label>
				{slack && (
					<label className="grid gap-1.5 text-sm">
						Event request URL
						<input
							className="rounded-md border border-gray-6 bg-gray-2 px-3 py-2 text-sm"
							value={`${origin}/api/integrations/slack/events`}
							readOnly
						/>
					</label>
				)}
				<div className="grid gap-3 sm:grid-cols-2">
					<label
						htmlFor={`${formId}-client-id`}
						className="grid gap-1.5 text-sm"
					>
						Client ID
						<Input
							id={`${formId}-client-id`}
							name="clientId"
							defaultValue={clientId ?? ""}
							maxLength={512}
							required
						/>
					</label>
					<label
						htmlFor={`${formId}-client-secret`}
						className="grid gap-1.5 text-sm"
					>
						Client secret
						<Input
							id={`${formId}-client-secret`}
							name="clientSecret"
							type="password"
							autoComplete="new-password"
							maxLength={2048}
							required
						/>
					</label>
				</div>
				{slack && (
					<label
						htmlFor={`${formId}-signing-secret`}
						className="grid gap-1.5 text-sm"
					>
						Signing secret
						<Input
							id={`${formId}-signing-secret`}
							name="signingSecret"
							type="password"
							autoComplete="new-password"
							maxLength={2048}
							required
						/>
					</label>
				)}
				<div className="flex flex-wrap items-center gap-3">
					<Button type="submit" size="sm" disabled={pending}>
						{pending ? "Saving…" : "Save credentials"}
					</Button>
					{state.error && (
						<output className="text-sm text-red-11">{state.error}</output>
					)}
					{state.saved && (
						<output className="text-sm text-green-600">
							Credentials saved.
						</output>
					)}
				</div>
			</form>
		</details>
	);
}
