import { describe, expect, it, vi } from "vitest";
import { transcriptionSession } from "./transcription.js";

const session = { type: "transcription", audio: { input: { transcription: { model: "gpt-live-transcribe" }, turn_detection: null } } };
const expires_at = Math.ceil(Date.now() / 1000) + 60;
const result = { value: "short", session, expires_at, privateField: "never forward" };

describe("voice credentials", () => {
  it("only returns an expiring transcription credential", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json(result));
    expect(await transcriptionSession("server", "hashed", request)).toEqual({ value: "short", expiresAt: expires_at });
    const [url, init] = request.mock.calls[0]!;
    expect(url).toBe("https://api.openai.com/v1/realtime/client_secrets");
    expect(init?.headers).toMatchObject({ "OpenAI-Safety-Identifier": "hashed", Authorization: "Bearer server" });
    expect(JSON.parse(String(init?.body))).toMatchObject({ session });
  });
  it.each([{ value: "" }, { value: "server" }, { expires_at: 1 }, { session: { type: "realtime" } }])("rejects invalid secrets", async (patch) => {
    await expect(transcriptionSession("server", "hashed", async () => Response.json({ ...result, ...patch }))).rejects.toThrow("Invalid session");
  });
});
