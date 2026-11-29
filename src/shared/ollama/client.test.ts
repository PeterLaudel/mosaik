import { generateText } from "./client";

function streamFromChunks(chunks: object[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(`${JSON.stringify(chunk)}\n`));
      }
      controller.close();
    },
  });
}

describe("generateText", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("concatenates streamed content chunks into the final text", async () => {
    const body = streamFromChunks([
      { message: { role: "assistant", content: "Hallo " }, done: false },
      { message: { role: "assistant", content: "Welt" }, done: false },
      { message: { role: "assistant", content: "" }, done: true },
    ]);
    global.fetch = jest.fn().mockResolvedValue(new Response(body, { status: 200 })) as typeof fetch;

    const result = await generateText({ system: "system prompt", user: "user message" });

    expect(result).toBe("Hallo Welt");
  });

  it("sends the text model and plain messages by default", async () => {
    const body = streamFromChunks([{ message: { role: "assistant", content: "ok" }, done: true }]);
    const mockedFetch = jest.fn().mockResolvedValue(new Response(body, { status: 200 }));
    global.fetch = mockedFetch as typeof fetch;

    await generateText({ system: "system prompt", user: "user message" });

    const [, init] = mockedFetch.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({
      model: process.env.OLLAMA_MODEL || "mistral",
      messages: [
        { role: "system", content: "system prompt" },
        { role: "user", content: "user message" },
      ],
    });
  });

  it("sends images with the user message to the given model", async () => {
    const body = streamFromChunks([{ message: { role: "assistant", content: "ok" }, done: true }]);
    const mockedFetch = jest.fn().mockResolvedValue(new Response(body, { status: 200 }));
    global.fetch = mockedFetch as typeof fetch;

    await generateText({ system: "lies", user: "Seite 1", images: ["aW1hZ2U="], model: "qwen2.5vl" });

    const [, init] = mockedFetch.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({
      model: "qwen2.5vl",
      messages: [
        { role: "system", content: "lies" },
        { role: "user", content: "Seite 1", images: ["aW1hZ2U="] },
      ],
    });
  });

  it("throws when the response is not ok", async () => {
    global.fetch = jest.fn().mockResolvedValue(new Response(null, { status: 500 })) as typeof fetch;

    await expect(generateText({ system: "system prompt", user: "user message" })).rejects.toThrow(
      "Ollama request failed with status 500"
    );
  });
});
