# Su Wanning — a voice-first NPC you can call

Su Wanning (苏晚宁) is an original fictional character: a 26-year-old knitwear
designer from a small coastal town in Zhejiang, quietly elegant, a little
wistful, who styles people by the weather. This project brings her to life on
a real phone call for the **Twilio Voice AI Hackathon, Track 2: The
Voice-First NPC**.

Call the number and she answers in character, remembers what you tell her
during the call, reacts when you interrupt her, and offers scenes:
press **1** for her café, **2** and she styles an outfit for your day,
**3** for a story from her hometown. She speaks English by default and
switches to Chinese if you do.

## How it works

- **Twilio Conversation Relay** handles the call, speech-to-text,
  text-to-speech and turn-taking.
- `POST /twiml` returns TwiML connecting the call to this server's WebSocket.
- `WS /relay` receives `setup` / `prompt` / `interrupt` / `dtmf` messages and
  streams back `text` tokens from any OpenAI-compatible LLM, so she starts
  speaking before the full reply is generated.
- `persona.js` holds her character bible and speaking rules: short spoken
  sentences, one gentle question at a time, memory of caller details.

## Run it

```bash
npm install
cp .env.example .env   # fill in LLM_API_KEY, PUBLIC_HOST, TWILIO_AUTH_TOKEN
npm start
```

Then point a Twilio voice number's webhook at `https://<your-host>/twiml`.
Without an LLM key the server runs in offline demo mode with canned
in-character lines, which is also how `npm test` simulates a call locally.

## Status

Prototype: server, persona, TwiML, DTMF scenes, interrupt handling and
webhook signature validation are in place and locally tested. Remaining:
deploy, attach a Twilio number, tune her voice, record the demo video.
