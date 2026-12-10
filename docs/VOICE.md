# Voice companion

Goal: a real conversation about the day's briefing — not just reading it aloud. The narrator presents the stories, you interrupt, skip, jump, ask "why does this matter?", ask for sources, and later resume where you left off. Reported facts and the narrator's interpretation stay separate.

## What exists today (this repository)

- **Read-only editorial interface** (`src/companion/editorial.mjs`) over your saved briefings: `get_daily_brief`, `get_story`, `get_story_sources`, `search_editorial_archive`. No writes, no network, dates are validated so paths cannot escape the briefing folder.
- **MCP server** (`node src/cli.mjs mcp`, stdio) exposing those four tools to any MCP-capable client on your machine.
- **Conversation session** (`src/companion/session.mjs`): story-by-story narration, Turkish and English commands (`sonraki/next`, `önceki/back`, `tekrar/repeat`, `3. haber`, `kaynak/sources`, `dur/stop`, `devam/resume`, `X hakkında / about X`), follow-up questions answered by your own ChatGPT account (Sign in with ChatGPT, text) from the story's facts, context and interpretation, and a saved position so the next session resumes.
- **Terminal companion** (`node src/cli.mjs talk [--say]`): type to talk. With `--say` the operating system's own speech engine reads aloud (Windows SAPI; `espeak-ng` or `spd-say` on Linux). Typing while it speaks stops the sentence — interruption works.

## What the official OpenAI options allow (checked 10 December 2026)

| Path | Status for a ChatGPT Plus user |
|---|---|
| Sign in with ChatGPT (this app's text inference) | Works with your plan. Audio input and transcription are listed as **not supported** in the SIWC preview limitations. |
| GPT-Live (`gpt-live-1.1`, full duplex, WebRTC/WebSocket) | API product: authenticated with an OpenAI project API key on your server, **billed by session duration plus backend usage**. Not part of a ChatGPT plan. |
| Realtime API / chained voice agents (Agents SDK) | API products, API billing. |
| API credits for ChatGPT subscribers | Only eligible **Pro and Business** subscriptions; ChatGPT and API billing stay separate. |
| ChatGPT voice mode using a custom MCP app | Custom MCP apps are documented for ChatGPT developer mode (Business/Enterprise/Edu, plus reported read-only use on individual plans). No official documentation says voice mode can call them; community reports say tools do not carry over to voice. Treat as **not available** until documented. |

Conclusion: a genuine voice conversation that stays inside a Plus plan, with no extra billing, is not offered officially today. GPT-Live is the right technology for full-duplex voice, but it is a separately billed API.

## Path forward

1. **Now, free, local:** `talk --say` — typed input, local speech output, interruption. Add local speech-to-text (an offline engine the user installs) to replace typing; the session API already takes plain text, so no other change is needed.
2. **When the owner chooses to pay for API voice:** a GPT-Live client (Windows PWA / Android) with client-side delegation whose function tools call the same four read-only operations. Audio goes directly between the client and OpenAI; the editorial interface never sees audio or credentials.
3. **If OpenAI documents MCP apps in ChatGPT voice mode** for the user's plan: publish the same four tools as a remote, read-only MCP app.
