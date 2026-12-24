// Simulates Twilio Conversation Relay messages against a local server.
import WebSocket from "ws";

const ws = new WebSocket("ws://127.0.0.1:18080/relay");
let reply = "";
const timer = setTimeout(() => { console.error("FAIL: timeout"); process.exit(1); }, 8000);

ws.on("open", () => {
  ws.send(JSON.stringify({ type: "setup", callSid: "CA-test", from: "+10000000000", to: "+19999999999" }));
  ws.send(JSON.stringify({ type: "prompt", voicePrompt: "Hi Wanning, I am Li, it is raining here.", lang: "en-US", last: true }));
});
ws.on("message", (raw) => {
  const msg = JSON.parse(raw);
  if (msg.type === "text") {
    reply += msg.token;
    if (msg.last) {
      clearTimeout(timer);
      console.log("Wanning replied:", reply);
      console.log(reply.length > 10 ? "PASS" : "FAIL: reply too short");
      ws.close();
      process.exit(reply.length > 10 ? 0 : 1);
    }
  }
});
ws.on("error", (e) => { console.error("FAIL", e.message); process.exit(1); });
