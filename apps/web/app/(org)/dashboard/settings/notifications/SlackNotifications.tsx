"use client";

import { Button, Select } from "@cap/ui";
import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import {
	connectSlackNotifications,
	disconnectSlackNotifications,
	sendSlackTestNotification,
} from "@/actions/notifications/slack";
import {
	SettingsCard,
	SettingsRow,
	SettingsSection,
} from "../organization/_components/settings-ui";

export function SlackNotifications({
	installations,
}: {
	installations: { id: string; name: string; connected: boolean }[];
}) {
	const router = useRouter();
	const [selected, setSelected] = useState(installations[0]?.id ?? "");
	const connected = installations.find(({ connected }) => connected);
	const create = useMutation({
		mutationFn: connectSlackNotifications,
		onError: () => toast.error("Could not start Slack connection"),
	});
	const disconnect = useMutation({
		mutationFn: disconnectSlackNotifications,
		onSuccess: () => {
			create.reset();
			router.refresh();
		},
		onError: () => toast.error("Could not disconnect Slack"),
	});

	const sendTest = useMutation({
		mutationFn: () => sendSlackTestNotification(),
		onSuccess: (result) => {
			if (result.success) toast.success("Test DM sent");
			else toast.error(result.message);
		},
		onError: () => toast.error("Could not send test DM"),
	});

	const command = create.data ? `/fresh-cap connect ${create.data}` : null;
	const copy = async () => {
		if (!command) return;
		try {
			await navigator.clipboard.writeText(command);
			toast.success("Slack command copied");
		} catch {
			toast.error("Copy the command from the page");
		}
	};

	return (
		<SettingsSection title="Slack">
			<SettingsCard>
				<SettingsRow
					title="Direct messages"
					description={
						connected
							? `Slack DMs are on in ${connected.name}. Your notification preferences apply to Slack too.`
							: installations.length
								? "Connect your Slack account to get direct messages for the notifications you enable."
								: "Ask an organization admin to install or reconnect the Fresh Cap Slack app to enable direct messages."
					}
					control={
						connected ? (
							<>
								<Button
									variant="gray"
									size="sm"
									disabled={sendTest.isPending || disconnect.isPending}
									spinner={sendTest.isPending}
									onClick={() => sendTest.mutate()}
								>
									Send test DM
								</Button>
								<Button
									variant="gray"
									size="sm"
									disabled={disconnect.isPending || sendTest.isPending}
									onClick={() => disconnect.mutate()}
								>
									Disconnect
								</Button>
							</>
						) : (
							installations.length > 0 && (
								<>
									{installations.length > 1 && (
										<Select
											placeholder="Slack workspace"
											value={selected}
											onValueChange={setSelected}
											options={installations.map(({ id, name }) => ({
												value: id,
												label: name,
											}))}
										/>
									)}
									<Button
										variant="gray"
										size="sm"
										disabled={!selected || create.isPending}
										onClick={() => create.mutate(selected)}
									>
										{command ? "New code" : "Connect Slack"}
									</Button>
								</>
							)
						)
					}
				/>
				{!connected && command && (
					<div className="grid gap-3 p-4 text-sm">
						<p className="text-gray-11">
							Run this command in{" "}
							{installations.find(({ id }) => id === create.variables)?.name ??
								"your Slack workspace"}{" "}
							within 10 minutes.
						</p>
						<code className="break-all text-gray-12">{command}</code>
						<div className="flex flex-wrap gap-2">
							<Button variant="gray" size="sm" onClick={() => void copy()}>
								Copy command
							</Button>
							<Button variant="gray" size="sm" onClick={() => router.refresh()}>
								Check connection
							</Button>
						</div>
					</div>
				)}
			</SettingsCard>
		</SettingsSection>
	);
}
