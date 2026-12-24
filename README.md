# Su Wanning — a voice-first NPC you can actually call

Su Wanning (苏晚宁) is an original fictional character: a knitwear designer from a small coastal town in Zhejiang, quietly elegant and a little wistful. This project brings her to life on a real phone call using Twilio Conversation Relay.

Call the configured Twilio number and she answers in character, remembers what you tell her during the call, and reacts when you interrupt her. Press **1** for her café, **2** for outfit styling, or **3** for a story from her hometown. Each key first confirms the selected scene aloud; pressing a key while she is speaking cancels that reply and starts the selected scene. She speaks English by default and can respond in Chinese.

## How it works

- **Twilio Conversation Relay** handles the call, speech-to-text, text-to-speech and turn-taking.
- `POST /twiml` returns TwiML connecting the call to this server's WebSocket.
- `WS /relay` receives `setup` / `prompt` / `interrupt` / `dtmf` messages and streams back text tokens from any OpenAI-compatible LLM.
- `conversation.js` confirms each DTMF scene, cancels any active generation when a new key or interruption arrives, and keeps completed turns in conversation history.
- `persona.js` holds her character bible and speaking rules: short spoken sentences, one gentle question at a time, and memory of caller details.

## Run it

```bash
npm install
cp .env.example .env   # fill in LLM_API_KEY, PUBLIC_HOST, TWILIO_AUTH_TOKEN
npm start
```

Then point a Twilio voice number's webhook at `https://<your-host>/twiml`.

Run the automated WebSocket and DTMF regression suite with:

```bash
npm test
```

The suite uses a deterministic mock LLM and verifies all three scene confirmations, DTMF during assistant speech, and Chinese-language confirmation.

## Status

The prototype includes the Conversation Relay server, character persona, webhook signature validation, interrupt handling, and three DTMF scenes with explicit acknowledgements. The DTMF behavior is covered by local automated tests.
