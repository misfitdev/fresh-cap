"use client";

import { Button, Input } from "@cap/ui";
import type { Organisation } from "@cap/web-domain";
import { Copy } from "lucide-react";
import { startTransition, useActionState, useId, useState } from "react";
import { toast } from "sonner";
import { saveDirectScimSettings } from "@/actions/organization/direct-scim";

function ScimCopyField({
	id,
	label,
	value,
	kind,
}: {
	id: string;
	label: string;
	value: string;
	kind: "endpoint" | "token";
}) {
	return (
		<div className="grid gap-1.5">
			<label htmlFor={id} className="text-sm text-gray-12">
				{label}
			</label>
			<div className="flex items-center gap-2">
				<Input
					id={id}
					value={value}
					readOnly
					autoComplete="off"
					className="min-w-0 flex-1"
				/>
				<Button
					type="button"
					variant="outline"
					size="xs"
					aria-label={`Copy SCIM ${kind}`}
					onClick={async () => {
						try {
							await navigator.clipboard.writeText(value);
							toast.success(`SCIM ${kind} copied`);
						} catch {
							toast.error(
								`Couldn't copy the ${kind}. Select it and copy it manually.`,
							);
						}
					}}
				>
					<Copy className="size-3.5" aria-hidden="true" />
					Copy {kind}
				</Button>
			</div>
		</div>
	);
}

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
	const [tokenState, tokenAction, tokenPending] = useActionState(
		saveDirectScimSettings.bind(null, organizationId),
		{},
	);
	const [domainState, domainAction, domainPending] = useActionState(
		saveDirectScimSettings.bind(null, organizationId),
		{},
	);
	const formId = useId();
	const [allowedDomains, setAllowedDomains] = useState(domains);
	const token = tokenState.token;
	const rotate = configured || Boolean(token);
	const pending = tokenPending || domainPending;

	return (
		<form
			action={rotate ? domainAction : tokenAction}
			className="mt-5 grid max-w-2xl gap-3"
		>
			<ScimCopyField
				id={`${formId}-endpoint`}
				label="SCIM endpoint"
				value={endpoint}
				kind="endpoint"
			/>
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
				value={rotate ? "save-domains" : "generate"}
			/>
			{rotate && (
				<p className="text-sm text-gray-11">
					Rotating the token invalidates the previous one.
				</p>
			)}
			<div className="flex flex-wrap gap-2">
				<Button type="submit" disabled={pending}>
					{rotate ? "Save domains" : "Generate token"}
				</Button>
				{rotate && (
					<Button
						type="button"
						variant="outline"
						disabled={pending}
						onClick={() => {
							if (
								!window.confirm(
									"Rotate the SCIM token? The current token stops working immediately. Provisioning will fail until you update your identity provider with the new token.",
								)
							)
								return;
							const form = new FormData();
							form.set("intent", "rotate");
							startTransition(() => tokenAction(form));
						}}
					>
						Rotate token
					</Button>
				)}
			</div>
			{domainState.domainsSaved && (
				<output className="text-sm text-gray-11">
					Allowed email domains saved.
				</output>
			)}
			{domainState.error && (
				<output className="text-sm text-red-11">{domainState.error}</output>
			)}
			{token && (
				<ScimCopyField
					id={`${formId}-token`}
					label="Copy this token before leaving this page"
					value={token}
					kind="token"
				/>
			)}
			{tokenState.error && (
				<output className="text-sm text-red-11">{tokenState.error}</output>
			)}
		</form>
	);
}
