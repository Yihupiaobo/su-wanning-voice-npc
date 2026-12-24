export const SCENES = Object.freeze({
  "1": Object.freeze({
    name: "café",
    prompt: "The caller selected the café scene. Continue in character: describe where you are sitting, then ask what they would order for you.",
    acknowledgement: Object.freeze({
      "en-US": "Café scene. Let's settle by the window. ",
      "zh-CN": "咖啡馆场景。我们坐到窗边吧。",
    }),
  }),
  "2": Object.freeze({
    name: "styling",
    prompt: "The caller selected the styling scene. Continue in character: ask about their day and the weather, then choose a sweater for them.",
    acknowledgement: Object.freeze({
      "en-US": "Styling scene. Tell me about your day and the weather; I'll pick a sweater for you. ",
      "zh-CN": "穿搭场景。告诉我你今天的安排和天气，我来为你挑一件毛衣。",
    }),
  }),
  "3": Object.freeze({
    name: "hometown story",
    prompt: "The caller selected the hometown story scene. Tell a short, wistful story about your hometown by the sea, then ask about theirs.",
    acknowledgement: Object.freeze({
      "en-US": "Hometown story scene. Let me tell you about the sea where I grew up. ",
      "zh-CN": "故乡故事场景。让我给你讲讲我在海边长大的地方。",
    }),
  }),
});

const containsChinese = (text = "") => /[\u4e00-\u9fff]/.test(text);

function resolveLanguage(message, fallback) {
  if (typeof message.lang === "string" && message.lang) {
    return message.lang.toLowerCase().startsWith("zh") ? "zh-CN" : "en-US";
  }
  if (containsChinese(message.voicePrompt)) return "zh-CN";
  if (message.voicePrompt) return "en-US";
  return fallback;
}

export function attachConversationRelay(wss, { streamReply, logger = console } = {}) {
  if (typeof streamReply !== "function") {
    throw new TypeError("attachConversationRelay requires a streamReply function");
  }

  wss.on("connection", (socket) => {
    const history = [];
    let activeTurn = null;
    let callerLanguage = "en-US";
    let nextTurnId = 0;
    const send = (message) => socket.readyState === 1 && socket.send(JSON.stringify(message));

    const cancelActiveTurn = () => {
      if (!activeTurn) return;
      activeTurn.controller.abort();
      activeTurn = null;
    };

    const runTurn = async ({ prompt, acknowledgement = "", language = callerLanguage }) => {
      cancelActiveTurn();
      const turn = { id: ++nextTurnId, controller: new AbortController() };
      activeTurn = turn;
      const userMessage = { role: "user", content: prompt };
      const turnHistory = [...history, userMessage].slice(-16);
      let full = "";
      let replyLanguage = language;
      const isCurrent = () => activeTurn === turn && !turn.controller.signal.aborted;

      if (acknowledgement) {
        send({ type: "text", token: acknowledgement, last: false, lang: replyLanguage });
      }

      try {
        for await (const token of streamReply(turnHistory, { signal: turn.controller.signal })) {
          if (!isCurrent()) return;
          full += token;
          if (containsChinese(token)) replyLanguage = "zh-CN";
          send({ type: "text", token, last: false, lang: replyLanguage });
        }
      } catch (error) {
        if (!isCurrent()) return;
        logger.error?.("LLM error", error.message);
        full = "Sorry, the line went quiet for a second. Say that again?";
        send({ type: "text", token: full, last: false, lang: replyLanguage });
      }

      if (!isCurrent()) return;
      send({ type: "text", token: "", last: true, lang: replyLanguage });
      if (full) history.push(userMessage, { role: "assistant", content: full });
      activeTurn = null;
    };

    socket.on("message", (raw) => {
      let message;
      try { message = JSON.parse(raw); } catch { return; }

      if (message.type === "setup") {
        logger.log?.("call started", message.callSid, "from", message.from);
        return;
      }

      if (message.type === "interrupt") {
        cancelActiveTurn();
        if (message.utteranceUntilInterrupt) {
          history.push({ role: "assistant", content: message.utteranceUntilInterrupt });
        }
        return;
      }

      if (message.type === "dtmf") {
        const scene = SCENES[String(message.digit)];
        if (!scene) return;
        const language = callerLanguage;
        void runTurn({
          prompt: scene.prompt,
          acknowledgement: scene.acknowledgement[language] || scene.acknowledgement["en-US"],
          language,
        });
        return;
      }

      if (message.type !== "prompt" || !message.voicePrompt) return;
      callerLanguage = resolveLanguage(message, callerLanguage);
      void runTurn({ prompt: message.voicePrompt, language: callerLanguage });
    });

    socket.on("close", cancelActiveTurn);
  });
}
