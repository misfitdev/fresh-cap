import { once } from "node:events";
import { createServer } from "node:http";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
	isVideoTranscriptionConfigured,
	transcribeVideoAudio,
} from "@/lib/video-transcription-provider";

const audio = "media bytes";
const requests: FormData[] = [];
const server = createServer(async (request, response) => {
	if (request.url === "/recording.mp3") {
		response.writeHead(200, { "Content-Type": "audio/mpeg" }).end(audio);
		return;
	}
	if (
		request.url !== "/v1/audio/transcriptions" ||
		request.method !== "POST" ||
		request.headers.authorization !== "Bearer model-test-key"
	) {
		response.writeHead(404).end();
		return;
	}
	const parts: Buffer[] = [];
	for await (const part of request) parts.push(Buffer.from(part));
	const form = await new Response(Buffer.concat(parts), {
		headers: { "Content-Type": request.headers["content-type"] ?? "" },
	}).formData();
	requests.push(form);
	response.writeHead(200, { "Content-Type": "application/json" }).end(
		JSON.stringify({
			text: "Hello",
			language: "en",
			...(form.get("language") === "fr"
				? {}
				: { words: [{ word: "Hello", start: 0.125, end: 0.75 }] }),
		}),
	);
});
let recordingUrl: string;

beforeAll(async () => {
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	if (!address || typeof address === "string")
		throw new Error("Missing test port");
	const origin = `http://127.0.0.1:${address.port}`;
	recordingUrl = `${origin}/recording.mp3`;
	vi.stubEnv("DATABASE_URL", "mysql://localhost/cap");
	vi.stubEnv("WEB_URL", origin);
	vi.stubEnv("NEXTAUTH_URL", origin);
	vi.stubEnv("NEXTAUTH_SECRET", "test");
	vi.stubEnv("CAP_AWS_BUCKET", "cap");
	vi.stubEnv("CAP_AWS_REGION", "us-east-1");
	vi.stubEnv("NEXT_PUBLIC_IS_CAP", undefined);
	vi.stubEnv("ASSEMBLY_API_KEY", undefined);
	vi.stubEnv("TRANSCRIPTION_BASE_URL", `${origin}/v1/`);
	vi.stubEnv("TRANSCRIPTION_MODEL", "local-whisper");
	vi.stubEnv("TRANSCRIPTION_API_KEY", "model-test-key");
});

afterAll(async () => {
	vi.unstubAllEnvs();
	await new Promise<void>((resolve, reject) => {
		server.close((error) => (error ? reject(error) : resolve()));
	});
});

it("uses the operator's model and converts its word times to milliseconds", async () => {
	expect(isVideoTranscriptionConfigured()).toBe(true);
	expect(await transcribeVideoAudio(recordingUrl, "auto")).toEqual({
		transcript: {
			words: [{ text: "Hello", start: 125, end: 750 }],
			language_code: "en",
			speech_model_used: "local-whisper",
		},
		durationMs: 750,
	});
	const request = requests.at(-1);
	expect(request?.get("model")).toBe("local-whisper");
	expect(request?.get("response_format")).toBe("verbose_json");
	expect(request?.get("timestamp_granularities[]")).toBe("word");
	expect(request?.has("language")).toBe(false);
	const file = request?.get("file");
	expect(file).toBeInstanceOf(File);
	if (!(file instanceof File)) throw new Error("Missing uploaded audio");
	expect(file.name).toBe("recording.mp3");
	expect(await file.text()).toBe(audio);
});

it("rejects speech with no word timestamps", async () => {
	await expect(transcribeVideoAudio(recordingUrl, "fr")).rejects.toThrow(
		"The transcription model must return word timestamps",
	);
	expect(requests.at(-1)?.get("language")).toBe("fr");
});
