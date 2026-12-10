# My Morning Brief

**Use your own ChatGPT account to receive a personalized daily briefing about the news that matters to you.**

My Morning Brief is a free, open-source (MIT) personal news companion. Every morning it reads the RSS feeds you choose, finds the stories that match your interests, and asks *your* ChatGPT account to tell you the 10–15 most interesting ones the way a well-read friend would: a short story, what the sources actually report, a bit of history or technical context, and the narrator's own take, clearly separated.

- Runs on your computer or your own small server (Windows, Linux, Linux ARM64).
- Uses [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source) with your own account. No API keys, no shared credentials, no central server, no account with us.
- No telemetry. Nothing leaves your machine except requests to your news feeds and to OpenAI.
- No dependencies beyond Node.js 20+.

## How it works

```
your RSS feeds ──► deduplicate + rank by your interests ──► your ChatGPT account writes the briefing
                                                                │
                     code checks it: every story must cite feed items by id,
                     links are attached from the feeds (the model never writes URLs),
                     numbers in "reported facts" must appear in the sources
                                                                ▼
                                      briefs/YYYY-MM-DD.html  +  .md
```

## Install

```bash
git clone https://github.com/v-s-p/my-morning-brief
cd my-morning-brief
node src/cli.mjs init        # creates your config file and prints its path
```

Edit the config (language, narrator, topics, regions, feeds, number of stories, time). Your config lives in your own config folder, never in the repository:

| OS | Config, credentials and briefings |
|---|---|
| Linux | `~/.config/my-morning-brief/` |
| Windows | `%APPDATA%\my-morning-brief\` |

Override with `MMB_HOME`.

## Sign in and run

```bash
node src/cli.mjs login       # opens ChatGPT sign-in in your browser
node src/cli.mjs ping        # one tiny request
node src/cli.mjs fetch       # what your feeds offer today (no AI call)
node src/cli.mjs brief       # today's briefing → briefs/YYYY-MM-DD.html (once per day; --force to redo)
node src/cli.mjs schedule    # prints the daily schedule setup for this machine
```

`status`, `models`, `usage` and `logout` are also available. No command prints tokens.

## Your own server (self-hosted VM)

The sign-in callback goes to `127.0.0.1`, so a headless server cannot complete it itself. Following OpenAI's [self-hosted VM guide](https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms): sign in on your laptop, hand the session to the VM over SSH, and let the VM refresh it from then on.

```bash
# on the VM
git clone https://github.com/v-s-p/my-morning-brief ~/my-morning-brief
cd ~/my-morning-brief && node src/cli.mjs init && node src/cli.mjs host     # creates the VM's persistent host ID

# on your laptop
node src/cli.mjs login
node src/cli.mjs handoff --to you@your-vm            # add --key path/to/key if ssh needs one

# on the VM
node src/cli.mjs brief
node src/cli.mjs schedule    # follow the printed systemd steps (includes a daily keepalive)
```

### Recommended on a shared server: a dedicated user

If other users or AI agents run on the same server, install under its own Linux user so they cannot read your ChatGPT credentials:

```bash
git clone https://github.com/v-s-p/my-morning-brief /tmp/mmb && sudo bash /tmp/mmb/ops/install-linux.sh --user brief --config /path/to/your-config.json
```

It creates the user (private home), installs Node.js 22 for it if needed (official build, checksum-verified), clones the app, installs your config, creates the host ID, enables the daily briefing and keepalive timers (time and `timezone` from your config, e.g. `"schedule": "05:15", "timezone": "Europe/Istanbul"`) and checks that the invoking user cannot read the new home. Note: anyone with passwordless sudo on the machine can still read everything; the script warns if the invoking user has it.

Then hand the session to that user from your laptop:

```bash
node src/cli.mjs handoff --to you@your-vm --as brief  # add --key path/to/key if ssh needs one
```

`handoff` runs `ssh` itself, sends the session to the VM's `import`, and deletes the laptop's tokens **only after the VM confirms it imported that exact package** (a fingerprint check). If SSH is refused or the import fails, nothing is deleted; fix the cause and run it again. Tokens are deleted, not revoked (revoking would end the VM's session too). `import` keeps the VM's own host ID, verifies the ID token signature and audience, and refreshes immediately, so any leftover laptop copy stops working. After that the laptop can stay switched off.

Known limitation from OpenAI: host-specific usage attribution and revocation of ChatGPT plan access for transferred sessions are not yet available. To end a session, run `logout` on the VM or disconnect the app in ChatGPT settings.

## Eligibility and usage

This project follows OpenAI's Sign in with ChatGPT token-sharing documentation for **open-source and locally hosted apps**. Each user signs in with their own account and uses their own plan; usage counts against that plan. If you want to offer something like this as a paid or remotely hosted service for other people, OpenAI asks you to complete its interest form first.

Plan usage limits apply. A `subscription_sharing_usage_limit_exceeded` error means wait; check ChatGPT Settings → Usage.

## News sources

Only feeds you configure are read, and only what they publish (title, link, date, short summary). Full articles are never downloaded or republished; every story links back to its sources. Feed terms differ by publisher. Use feeds for personal reading and respect each publisher's terms.

## Security

- Credentials: `siwc/<label>.json` in your config folder, written atomically, `0600` on Linux (folder `0700`). Never in git, logs or output.
- Local usage log `siwc-usage.jsonl` holds token counts and timings only.
- Refresh tokens rotate; refreshes are serialized with a lock file.

## Talk with your narrator

```bash
node src/cli.mjs talk          # story by story; Enter = next, ask questions, "sources", "3. haber", "dur"
node src/cli.mjs talk --say    # also reads aloud with your OS speech engine; typing interrupts
node src/cli.mjs mcp           # the same read-only tools for any MCP client (stdio)
```

Voice status and the path to full voice conversation: [docs/VOICE.md](docs/VOICE.md).

## Development

```bash
npm test      # mock OpenAI server + mock feeds; no real network, no real account
```

## License

MIT, see [LICENSE](LICENSE). No third-party code is bundled.
