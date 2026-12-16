import { z } from "zod";

const model = "gpt-live-transcribe";
const credential = z.object({
  value: z.string().min(1),
  expires_at: z.number().int(),
  session: z.object({
    type: z.literal("transcription"),
    audio: z.object({ input: z.object({
      transcription: z.object({ model: z.literal(model) }),
      turn_detection: z.null().optional(),
    }) }),
  }),
});

export async function transcriptionSession(key: string, subject: string, request = fetch) {
  const response = await request("https://api.openai.com/v1/realtime/client_secrets", {
    method: "POST", signal: AbortSignal.timeout(8000), redirect: "error",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json", "OpenAI-Safety-Identifier": subject },
    body: JSON.stringify({
      expires_after: { anchor: "created_at", seconds: 60 },
      session: { type: "transcription", audio: { input: { transcription: { model, delay: "low", keywords: ["Dubai Hills", "Jumeirah Village Circle", "Dubai Marina", "Downtown Dubai", "AED"] }, turn_detection: null } } },
    }),
  });
  if (!response.ok) throw new Error("Session unavailable");
  const parsed = credential.safeParse(await response.json());
  if (!parsed.success || parsed.data.expires_at <= Date.now() / 1000 || parsed.data.value === key) throw new Error("Invalid session");
  return { value: parsed.data.value, expiresAt: parsed.data.expires_at };
}
