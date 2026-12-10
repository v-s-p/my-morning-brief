# Voice companion

Goal: a real conversation about the day's briefing — not just reading it aloud. The narrator presents the stories, you interrupt, skip, jump, ask "why does this matter?", ask for sources, and later resume where you left off. Reported facts and the narrator's interpretation stay separate.

## What exists today (this repository)

- **Read-only editorial interface** (`src/companion/editorial.mjs`) over your saved briefings: `get_daily_brief`, `get_story`, `get_story_sources`, `search_editorial_archive`. No writes, no network, dates are validated so paths cannot escape the briefing folder.
- **MCP server** (`node src/cli.mjs mcp`, stdio) exposing those four tools to any MCP-capable client on your machine.
- **Conversation session** (`src/companion/session.mjs`): story-by-story narration, Turkish and English commands (`sonraki/next`, `önceki/back`, `tekrar/repeat`, `3. haber`, `kaynak/sources`, `dur/stop`, `devam/resume`, `X hakkında / about X`), follow-up questions answered by your own ChatGPT account (Sign in with ChatGPT, text) from the story's facts, context and interpretation, and a saved position so the next session resumes.
- **Terminal companion** (`node src/cli.mjs talk [--say]`): type to talk. With `--say` the operating system's own speech engine reads aloud (Windows SAPI; `espeak-ng` or `spd-say` on Linux). Typing while it speaks stops the sentence — interruption works.

## What the official OpenAI options allow (re-checked 10 December 2026)

| Path | Status for a ChatGPT Plus user |
|---|---|
| **ChatGPT Voice "Live" (GPT-Live) in the ChatGPT apps** | Official help article 20001274 ("ChatGPT Voice"): Live runs on web, iOS and Android, Plus gets 3 hours of GPT-Live-1.1 per rolling 24 h, and **Live can use the plugins and connected apps available to your account**; Voice does not change plugin access or permissions. Standard and Advanced voice retire on 11 December 2026. |
| Custom MCP server in ChatGPT | Added as a plugin via developer mode ("Add custom MCP server", web). Remote HTTPS (SSE or streaming HTTP) or Secure MCP Tunnel; ChatGPT cannot reach a server on localhost. |
| Custom MCP tools *inside* Live voice | Not stated explicitly for custom servers. It follows from "plugins available to your account" if the custom server is one of them; one public report (F. Viticci, Sept 2026) says his own custom MCP worked in Voice. **To be confirmed on the owner's Plus account.** |
| Sign in with ChatGPT (this app's text inference) | Works with your plan. Audio input/transcription not supported in the SIWC preview. |
| GPT-Live / Realtime API for our own app | Separate API billing (session duration + usage). Not used. |

Earlier text in this file said ChatGPT voice could not call custom MCP tools; that is superseded by the help article above.

## Owner test (Android, with the existing HAV connection)

1. Android ChatGPT → Settings → Voice → **Live**.
2. Start Live in a new chat and say: "HAV ile bilgisayarımdaki <bilinen bir dosya> dosyasını oku."
3. Pass if a tool call happens and the answer contains that file's content. Note whether a confirmation prompt appears and whether the answer is spoken.
4. Repeat once in Turkish and once in English; note the plugin name you had to say, if any.

If it passes, the morning-brief path is: **Live (Android) → MCP (remote HTTPS on Frankfurt) → read-only tools → Live speaks.**
The tools return the briefing already written at 05:15, so Live itself does the talking; no second model call per question is needed. A follow-up that needs fresh reasoning can still go to SIWC on Frankfurt as one extra tool (`ask_editor`), but that is optional.

## Path forward

1. **Now, free, local:** `talk --say` — typed input, local speech output, interruption. Add local speech-to-text (an offline engine the user installs) to replace typing; the session API already takes plain text, so no other change is needed.
2. **Only if the owner ever chooses to pay for API voice:** a GPT-Live client (Windows PWA / Android) with client-side delegation whose function tools call the same four read-only operations. Audio goes directly between the client and OpenAI; the editorial interface never sees audio or credentials.
3. **If the owner test passes:** publish the same four read-only tools as a remote MCP server (streamable HTTP, OAuth) on Frankfurt and add it to ChatGPT as a custom MCP plugin. No new voice engine, no paid API, no Android app.
