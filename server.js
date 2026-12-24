// Su Wanning — a voice-first NPC you can actually call.
// Twilio Conversation Relay handles STT/TTS/turn-taking; this server
// receives transcripts over a WebSocket and streams back text tokens.
import http from "node:http";
import crypto from "node:crypto";
import { WebSocketServer } from "ws";
import { SYSTEM_PROMPT, WELCOME, FALLBACK_LINES } from "./persona.js";
import { attachConversationRelay } from "./conversation.js";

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
  const data = url + Object.keys(params).sort().map((key) => key + params[key]).join("");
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
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const params = Object.fromEntries(new URLSearchParams(body));
      const fullUrl = `https://${PUBLIC_HOST || req.headers.host}/twiml`;
      if (!validTwilioSignature(req, fullUrl, params)) {
        res.writeHead(403);
        return res.end("bad signature");
      }
      res.writeHead(200, { "content-type": "text/xml" });
      res.end(twiml(PUBLIC_HOST || req.headers.host));
    });
    return;
  }
  res.writeHead(404);
  res.end("not found");
});

async function* streamLLM(history, { signal } = {}) {
  if (!LLM_KEY) { // offline demo mode: canned in-character lines
    if (signal?.aborted) return;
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
    signal,
  });
  if (!resp.ok) throw new Error(`LLM ${resp.status}`);
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of resp.body) {
    buf += decoder.decode(chunk, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop();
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
attachConversationRelay(wss, { streamReply: streamLLM });

server.listen(PORT, () => console.log(`Su Wanning listening on :${PORT}`));
