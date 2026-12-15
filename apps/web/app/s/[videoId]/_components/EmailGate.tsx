"use client";

import { buildEnv } from "@cap/env";
import type { Video } from "@cap/web-domain";
import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { unlockVideoWithEmail } from "@/actions/videos/email-gate";
import { verifyVideoPassword } from "@/actions/videos/password";
import { PasswordDoodle } from "@/components/paper-state/doodles";
import {
	PaperState,
	paperStateStyles as styles,
} from "@/components/paper-state/PaperState";

export function EmailGate({
	videoId,
	allowPassword = false,
}: {
	videoId: Video.VideoId;
	allowPassword?: boolean;
}) {
	const [method, setMethod] = useState<"email" | "password">("email");
	const [value, setValue] = useState("");
	const usePassword = allowPassword && method === "password";
	const router = useRouter();
	const unlock = useMutation({
		mutationFn: async () =>
			usePassword
				? verifyVideoPassword(videoId, value)
				: unlockVideoWithEmail(videoId, value),
		onSuccess: (result) => {
			if (result.success) router.refresh();
		},
	});
	const busy = unlock.isPending || unlock.data?.success === true;
	const error =
		unlock.data?.error ??
		(unlock.isError ? "Could not unlock this video. Please try again." : null);

	return (
		<PaperState
			homeHref={buildEnv.NEXT_PUBLIC_WEB_URL}
			doodle={<PasswordDoodle />}
			title={
				allowPassword
					? "Enter your email or password to watch"
					: "Enter your email to watch"
			}
			lede={
				usePassword
					? "Enter the password the owner gave you."
					: "Your email will be shared with the organization that shared this video."
			}
		>
			<form
				className={styles.form}
				onSubmit={(event) => {
					event.preventDefault();
					if (!busy) unlock.mutate();
				}}
			>
				<input
					className={styles.input}
					type={usePassword ? "password" : "email"}
					aria-label={usePassword ? "Password" : "Email address"}
					aria-invalid={Boolean(error)}
					placeholder={usePassword ? "Password" : "you@example.com"}
					autoComplete={usePassword ? "current-password" : "email"}
					required
					maxLength={usePassword ? undefined : 254}
					value={value}
					onChange={(event) => {
						setValue(event.target.value);
						if (error) unlock.reset();
					}}
				/>
				<button type="submit" className={styles.cta} disabled={busy}>
					{busy ? "Unlocking…" : "Watch video"}
				</button>
				{error && (
					<p className={styles.error} role="alert">
						{error}
					</p>
				)}
				{allowPassword && (
					<button
						type="button"
						className="text-sm text-gray-11 underline underline-offset-2"
						disabled={busy}
						onClick={() => {
							setMethod(usePassword ? "email" : "password");
							setValue("");
							unlock.reset();
						}}
					>
						{usePassword ? "Use email instead" : "Use a password instead"}
					</button>
				)}
			</form>
		</PaperState>
	);
}
