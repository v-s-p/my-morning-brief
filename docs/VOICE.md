# Toward voice

The MVP produces a text briefing (Markdown + HTML). Voice is a planned capability. This page records what is known and what is not, so nobody builds on assumptions.

## What Sign in with ChatGPT gives us today
- Text (and, where the model accepts them, image/file) inference through the Responses API with the user's own plan.
- The SIWC preview limitations list **audio/video input, the Files upload API and the transcription API as not supported**.
- Nothing in the SIWC documentation grants access to ChatGPT voice mode. **Do not assume that SIWC text inference includes ChatGPT voice.** Audio *output* through this route is not documented; treat it as unavailable until OpenAI documents it.

## Paths that do not depend on SIWC audio
1. **Local text-to-speech (recommended first step).** Convert the finished briefing to speech on the user's own machine:
   - Windows: the built-in speech synthesizer (`System.Speech`) from PowerShell.
   - Linux (including ARM64): an offline TTS engine installed by the user. Check the engine's own license before bundling anything; this project does not ship one.
   This keeps the "your account, your machine" promise and costs nothing.
2. **Listening in ChatGPT.** Open the day's briefing and use the ChatGPT apps' own read-aloud or voice features manually. No automation, no credentials involved.
3. **OpenAI audio APIs.** Speech generation and realtime voice exist on the OpenAI API platform, but they are billed API products, not part of the user's ChatGPT plan via SIWC. Optional at most, never required.

## Interactive conversation
Asking follow-up questions about a story is possible as text today (send the story plus the question as `input`). Spoken conversation needs one of the voice paths above. To be investigated once OpenAI documents audio for SIWC.
