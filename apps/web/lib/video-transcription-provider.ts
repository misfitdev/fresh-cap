import { serverEnv } from "@cap/env";
import {
	AI_GENERATION_LANGUAGE_AUTO,
	type AiGenerationLanguage,
} from "@cap/web-domain";
import { z } from "zod";
import {
	createAssemblyAIClient,
	getAssemblyAITranscriptionOptions,
} from "@/lib/assemblyai";
import type { AssemblyAIEditResult } from "@/lib/edit-transcript";
import { fetchStorageUrl } from "@/lib/storage-fetch";

const customTranscript = z.object({
	text: z.string(),
	duration: z.number().nonnegative().optional(),
	language: z.string().optional(),
	words: z
		.array(
			z.object({
				word: z.string(),
				start: z.number().nonnegative(),
				end: z.number().nonnegative(),
			}),
		)
		.optional(),
});

export function usesCustomVideoTranscription() {
	const env = serverEnv();
	return Boolean(env.TRANSCRIPTION_BASE_URL || env.TRANSCRIPTION_MODEL);
}

export function isVideoTranscriptionConfigured() {
	const env = serverEnv();
	if (usesCustomVideoTranscription()) {
		return Boolean(env.TRANSCRIPTION_BASE_URL && env.TRANSCRIPTION_MODEL);
	}
	return Boolean(env.ASSEMBLY_API_KEY);
}

export async function transcribeVideoAudio(
	audioUrl: string,
	language: AiGenerationLanguage,
): Promise<{ transcript: AssemblyAIEditResult; durationMs: number }> {
	const audio = await fetchStorageUrl(audioUrl);
	if (!audio.ok) {
		throw new Error(`Could not download transcription audio (${audio.status})`);
	}

	if (!usesCustomVideoTranscription()) {
		const transcript = await createAssemblyAIClient().transcripts.transcribe({
			audio: Buffer.from(await audio.arrayBuffer()),
			...getAssemblyAITranscriptionOptions(language),
		});
		if (transcript.status === "error") {
			throw new Error(
				`AssemblyAI transcription failed (id=${transcript.id}): ${transcript.error ?? "Unknown error"}`,
			);
		}
		return { transcript, durationMs: (transcript.audio_duration ?? 0) * 1000 };
	}

	const result = await transcribeCustomAudio(await audio.blob(), language);
	if (result.words.length === 0)
		throw new Error("Custom transcription found no spoken audio");
	return {
		transcript: {
			words: result.words,
			language_code: result.language,
			speech_model_used: result.model,
		},
		durationMs: result.durationMs,
	};
}

export async function transcribeCustomAudio(
	audio: Blob,
	language: AiGenerationLanguage,
) {
	const env = serverEnv();
	if (!env.TRANSCRIPTION_BASE_URL || !env.TRANSCRIPTION_MODEL) {
		throw new Error("Custom transcription requires an endpoint and model");
	}
	const endpoint = new URL(env.TRANSCRIPTION_BASE_URL);
	if (
		!/^https?:$/.test(endpoint.protocol) ||
		endpoint.username ||
		endpoint.password
	) {
		throw new Error(
			"The transcription endpoint must be an HTTP(S) URL without credentials",
		);
	}
	endpoint.pathname = `${endpoint.pathname.replace(/\/+$/, "")}/audio/transcriptions`;
	const form = new FormData();
	const extension = audio.type === "audio/mpeg" ? "mp3" : "mp4";
	form.append("file", audio, `recording.${extension}`);
	form.append("model", env.TRANSCRIPTION_MODEL);
	form.append("response_format", "verbose_json");
	form.append("timestamp_granularities[]", "word");
	if (language !== AI_GENERATION_LANGUAGE_AUTO) {
		form.append("language", language);
	}
	const response = await fetch(endpoint, {
		method: "POST",
		body: form,
		headers: env.TRANSCRIPTION_API_KEY
			? { Authorization: `Bearer ${env.TRANSCRIPTION_API_KEY}` }
			: undefined,
		redirect: "error",
		signal: AbortSignal.timeout(10 * 60 * 1000),
	});
	if (!response.ok) {
		throw new Error(`Custom transcription request failed (${response.status})`);
	}
	const result = customTranscript.parse(await response.json());
	if (result.text.trim() && !result.words?.length) {
		throw new Error("The transcription model must return word timestamps");
	}
	const words = (result.words ?? []).map(({ word, start, end }) => ({
		text: word,
		start: start * 1000,
		end: end * 1000,
	}));
	return {
		text: result.text,
		words,
		language:
			(language === AI_GENERATION_LANGUAGE_AUTO ? result.language : language) ??
			null,
		model: env.TRANSCRIPTION_MODEL,
		durationMs:
			result.duration === undefined
				? words.reduce((latest, { end }) => Math.max(latest, end), 0)
				: result.duration * 1000,
	};
}
