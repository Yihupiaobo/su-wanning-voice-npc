import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import WebSocket, { WebSocketServer } from "ws";
import { attachConversationRelay, SCENES } from "../conversation.js";

async function createHarness(streamReply) {
  const httpServer = createServer();
  const wss = new WebSocketServer({ server: httpServer, path: "/relay" });
  attachConversationRelay(wss, {
    streamReply,
    logger: { log() {}, error() {} },
  });
  await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));

  const socket = new WebSocket(`ws://127.0.0.1:${httpServer.address().port}/relay`);
  await new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });

  const messages = [];
  const waiters = [];
  socket.on("message", (raw) => {
    messages.push(JSON.parse(raw));
    for (let index = waiters.length - 1; index >= 0; index -= 1) {
      const waiter = waiters[index];
      if (!waiter.predicate(messages)) continue;
      clearTimeout(waiter.timer);
      waiters.splice(index, 1);
      waiter.resolve(messages);
    }
  });

  return {
    socket,
    messages,
    waitFor(predicate, timeoutMs = 2000) {
      if (predicate(messages)) return Promise.resolve(messages);
      return new Promise((resolve, reject) => {
        const waiter = { predicate, resolve, reject, timer: null };
        waiter.timer = setTimeout(() => {
          const index = waiters.indexOf(waiter);
          if (index !== -1) waiters.splice(index, 1);
          reject(new Error("Timed out waiting for relay message"));
        }, timeoutMs);
        waiters.push(waiter);
      });
    },
    async close() {
      if (socket.readyState === WebSocket.OPEN) {
        await new Promise((resolve) => {
          socket.once("close", resolve);
          socket.close();
        });
      }
      await new Promise((resolve) => wss.close(resolve));
      await new Promise((resolve) => httpServer.close(resolve));
    },
  };
}

for (const [digit, scene] of Object.entries(SCENES)) {
  test(`DTMF ${digit} clearly confirms the ${scene.name} scene`, async () => {
    const receivedPrompts = [];
    const harness = await createHarness(async function* (history) {
      receivedPrompts.push(history.at(-1).content);
      yield "Here is the scene continuation.";
    });

    try {
      const finalReply = harness.waitFor((messages) =>
        messages.some((message) => message.type === "text" && message.last));
      harness.socket.send(JSON.stringify({ type: "dtmf", digit }));
      const messages = await finalReply;
      const spoken = messages
        .filter((message) => message.type === "text")
        .map((message) => message.token)
        .join("");

      assert.ok(spoken.startsWith(scene.acknowledgement["en-US"]));
      assert.equal(receivedPrompts.length, 1);
      assert.equal(receivedPrompts[0], scene.prompt);
      assert.equal(messages.find((message) => message.type === "text").lang, "en-US");
    } finally {
      await harness.close();
    }
  });
}

test("DTMF pressed during assistant speech cancels the old reply and starts the selected scene", async () => {
  let markFirstReplyStarted;
  let markOldReplyFinished;
  let markAbortObserved;
  const firstReplyStarted = new Promise((resolve) => { markFirstReplyStarted = resolve; });
  const oldReplyFinished = new Promise((resolve) => { markOldReplyFinished = resolve; });
  const abortObserved = new Promise((resolve) => { markAbortObserved = resolve; });
  const generationPrompts = [];

  const harness = await createHarness(async function* (history, { signal }) {
    const prompt = history.at(-1).content;
    generationPrompts.push(prompt);
    if (prompt === "Tell me something while you think.") {
      markFirstReplyStarted();
      try {
        yield "Old reply has started.";
        await new Promise((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener("abort", resolve, { once: true });
        });
        markAbortObserved();
        yield "STALE OLD REPLY MUST NOT BE SENT.";
      } finally {
        markOldReplyFinished();
      }
      return;
    }
    yield "The new scene is underway.";
  });

  try {
    const firstToken = harness.waitFor((messages) => messages.some((message) =>
      message.type === "text" && message.token === "Old reply has started."));
    harness.socket.send(JSON.stringify({
      type: "prompt",
      voicePrompt: "Tell me something while you think.",
      lang: "en-US",
      last: true,
    }));
    await Promise.all([firstReplyStarted, firstToken]);

    const finalReply = harness.waitFor((messages) =>
      messages.some((message) => message.type === "text" && message.last));
    harness.socket.send(JSON.stringify({ type: "dtmf", digit: "2" }));
    const messages = await finalReply;
    await Promise.all([abortObserved, oldReplyFinished]);

    const spokenTokens = messages
      .filter((message) => message.type === "text")
      .map((message) => message.token);
    assert.ok(spokenTokens.includes(SCENES["2"].acknowledgement["en-US"]));
    assert.ok(spokenTokens.includes("The new scene is underway."));
    assert.ok(!spokenTokens.includes("STALE OLD REPLY MUST NOT BE SENT."));
    assert.deepEqual(generationPrompts, [
      "Tell me something while you think.",
      SCENES["2"].prompt,
    ]);
  } finally {
    await harness.close();
  }
});

test("scene acknowledgement follows the caller's Chinese language", async () => {
  const harness = await createHarness(async function* (history) {
    yield "好呀。";
  });

  try {
    const firstFinal = harness.waitFor((messages) =>
      messages.some((message) => message.type === "text" && message.last));
    harness.socket.send(JSON.stringify({
      type: "prompt",
      voicePrompt: "我今天有点累。",
      lang: "zh-CN",
      last: true,
    }));
    await firstFinal;

    const secondFinal = harness.waitFor((messages) =>
      messages.filter((message) => message.type === "text" && message.last).length >= 2);
    harness.socket.send(JSON.stringify({ type: "dtmf", digit: "2" }));
    const messages = await secondFinal;
    const secondReply = messages.filter((message) => message.type === "text").slice(2);

    assert.ok(secondReply[0].token.startsWith(SCENES["2"].acknowledgement["zh-CN"]));
    assert.equal(secondReply[0].lang, "zh-CN");
  } finally {
    await harness.close();
  }
});
