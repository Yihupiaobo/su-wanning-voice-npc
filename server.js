// Su Wanning — a voice-first NPC you can actually call.
// Twilio Conversation Relay handles STT/TTS/turn-taking; this server
// receives transcripts over a WebSocket and streams back text tokens.
import http from "node:http";
import crypto from "node:crypto";
import { WebSocketServer } from "ws";
import { SYSTEM_PROMPT, WELCOME, FALLBACK_LINES } from "./persona.js";

const PORT = process.env.PORT || 8080;
const LLM_BASE = process.env.LLM_BASE_URL || "https://api.openai.com/v1";
const LLM_KEY = process.env.LLM_API_KEY || "";
const LLM_MODEL = process.env.LLM_MODEL || "gpt-4o-mini";
const PUBLIC_HOST = process.env.PUBLIC_HOST || ""; // e.g. su-wanning.onrender.com
const TWILIO_AUTH_TOKEN = process.env.TWILIO_AUTH_TOKEN || "";

function twiml(host) {
  const wsUrl = `wss://${host}/relay`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect>
    <ConversationRelay url="${wsUrl}"
      welcomeGreeting="${WELCOME}"
      language="en-US"
      ttsProvider="ElevenLabs"
      dtmfDetection="true"
      reportInputDuringAgentSpeech="any"
      interruptible="any">
      <Language code="en-US" ttsProvider="ElevenLabs" />
      <Language code="zh-CN" ttsProvider="ElevenLabs" />
    </ConversationRelay>
  </Connect>
</Response>`;
}

// Twilio webhook signature: base64(HMAC-SHA1(authToken, url + sorted k+v))
function validTwilioSignature(req, url, params) {
  if (!TWILIO_AUTH_TOKEN) return true; // not configured yet (local dev)
  const sig = req.headers["x-twilio-signature"] || "";
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join("");
  const expected = crypto.createHmac("sha1", TWILIO_AUTH_TOKEN).update(data).digest("base64");
  return sig.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ ok: true, character: "Su Wanning" }));
  }
  if (url.pathname === "/twiml" && (req.method === "POST" || req.method === "GET")) {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const params = Object.fromEntries(new URLSearchParams(body));
      const fullUrl = `https://${PUBLIC_HOST || req.headers.host}/twiml`;
      if (!validTwilioSignature(req, fullUrl, params)) {
        res.writeHead(403); return res.end("bad signature");
      }
      res.writeHead(200, { "content-type": "text/xml" });
      res.end(twiml(PUBLIC_HOST || req.headers.host));
    });
    return;
  }
  res.writeHead(404); res.end("not found");
});

async function* streamLLM(history) {
  if (!LLM_KEY) { // offline demo mode: canned in-character lines
    yield FALLBACK_LINES[Math.floor(Math.random() * FALLBACK_LINES.length)];
    return;
  }
  const resp = await fetch(`${LLM_BASE}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${LLM_KEY}` },
    body: JSON.stringify({
      model: LLM_MODEL, stream: true, temperature: 0.9, max_tokens: 220,
      messages: [{ role: "system", content: SYSTEM_PROMPT }, ...history],
    }),
  });
  if (!resp.ok) throw new Error(`LLM ${resp.status}`);
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of resp.body) {
    buf += decoder.decode(chunk, { stream: true });
    const lines = buf.split("\n"); buf = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      try {
        const token = JSON.parse(data).choices?.[0]?.delta?.content;
        if (token) yield token;
      } catch { /* partial frame */ }
    }
  }
}

const wss = new WebSocketServer({ server, path: "/relay" });

wss.on("connection", (socket) => {
  const history = [];
  let speaking = false;
  const send = (obj) => socket.readyState === 1 && socket.send(JSON.stringify(obj));

  socket.on("message", async (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === "setup") {
      console.log("call started", msg.callSid, "from", msg.from);
      return;
    }
    if (msg.type === "interrupt") {
      // Caller talked over her: keep what she managed to say in history.
      if (msg.utteranceUntilInterrupt) {
        history.push({ role: "assistant", content: msg.utteranceUntilInterrupt });
      }
      speaking = false;
      return;
    }
    if (msg.type === "dtmf") {
      const scenes = {
        "1": "The caller pressed 1. Slip into your café scene: describe where you are sitting, then ask what they would order for you.",
        "2": "The caller pressed 2. Start the styling game: ask about their day and the weather, then promise to pick them a sweater.",
        "3": "The caller pressed 3. Tell a short, wistful story about your hometown by the sea, then ask about theirs.",
      };
      if (scenes[msg.digit]) msg = { type: "prompt", voicePrompt: `[stage direction, do not mention it] ${scenes[msg.digit]}` };
      else return;
    }
    if (msg.type !== "prompt" || !msg.voicePrompt || speaking) return;

    speaking = true;
    history.push({ role: "user", content: msg.voicePrompt });
    // TTS language follows the caller / reply script (text-token lang
    // overrides the session default in Conversation Relay).
    let lang = /[\u4e00-\u9fff]/.test(msg.voicePrompt) ? "zh-CN" : "en-US";
    let full = "";
    try {
      for await (const token of streamLLM(history.slice(-16))) {
        full += token;
        if (/[\u4e00-\u9fff]/.test(token)) lang = "zh-CN";
        send({ type: "text", token, last: false, lang });
      }
    } catch (err) {
      console.error("LLM error", err.message);
      full = "Sorry, the line went quiet for a second. Say that again?";
      send({ type: "text", token: full, last: false, lang: "en-US" });
    }
    send({ type: "text", token: "", last: true, lang });
    if (full) history.push({ role: "assistant", content: full });
    speaking = false;
  });
});

server.listen(PORT, () => console.log(`Su Wanning listening on :${PORT}`));
