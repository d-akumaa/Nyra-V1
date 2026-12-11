# Nyra

A **personal WhatsApp bot** with an AI chat personality. It runs on your own WhatsApp number: whatever you send from
that number is the owner, so there are no staff roles, bans or permission tiers to manage. Built on
[Baileys](https://github.com/WhiskeySockets/Baileys), plain JSON storage, no database.

## What it does

- **Nyra, the chat personality.** Sassy, tsundere, quick. Talk to her in your own "message yourself" chat, or call her by name
  anywhere ("nyra, what's the capital of Peru?") or reply to one of her messages. She remembers people (a relationship tier per person),
  can see what a group has been saying lately, and keeps short notes about each chat.
- **Voice.** Send her a voice note and she answers with one; or ask in text ("reply with a voice"). Hearing uses Groq Whisper,
  speaking uses Microsoft Edge's free voices (`msedge-tts`, no key). Any failure falls back to text. `.chatbot voicetest` checks each stage.
- **Natural-language commands.** "nyra play soft and wet", "nyra make this an mp3" (reply to a video), "nyra remove the background".
- **Tools** (all prefix commands, `.menu` lists them): stickers (`.sticker`, `.take`, `.sp`, `.tg`, `.tm`), downloaders
  (YouTube, TikTok, Instagram, Facebook, Twitter/X, Reddit, Pinterest, Spotify, MediaFire, Snapchat), image tools
  (`.toimg`, `.togif`, `.rmbg`, `.upscale`), `.translate`, `.weather`, `.lyrics`, AI search and image generation, `.recap`
  (what did I miss in this group), and group tools (antilink, mute, warn, kick, tag, welcome, sleep switch).

## Who can use it

| Mode | Who is served |
|---|---|
| `private` (default) | only you (messages from the bot's own number) |
| `public` | everyone: they can DM Nyra and use the plugins. Commands marked OWNER (restart, reload, join, leave, ...) still need you |

Switch any time with `.mode public` / `.mode private`, or start in a mode with `INITIAL_MODE`.

How Nyra decides to answer:

- **Your own chat** (the "message yourself" chat): everything you write is for her.
- **Other chats** (groups, DMs with friends): only when a message starts with her name or replies to something the bot sent, so she never butts into your conversations.
- **Strangers in DMs** (public mode only): she answers every text.
- `.chatbot off` / `.chatbot on` silences her in one chat; `.chatbot quiet 30` for a while (`2h` works too).

## Setup

Requires Node 20+ and `ffmpeg` (voice replies, stickers, media tools).

```
npm install
cp .env.example .env        # add the AI keys you want from .env.ai.example
npm start
```

On first start scan the QR code in the console (WhatsApp > Linked devices), or set `USE_PAIRING_CODE=true` and `BOT_PHONE_NUMBER`
to log in with a pairing code. The WhatsApp session is saved in `sessions/`; runtime data (chat memory, state) lives in `data/`.
Both are git-ignored. **Never commit `.env`, `sessions/` or `data/`.**

You need only one text AI provider; Groq (free, several keys rotate automatically) powers the chat and voice hearing.
See `.env.ai.example` for every option.

## Commands you will use

| Command | |
|---|---|
| `.menu` | all commands |
| `.mode public` / `.mode private` | who can use the bot |
| `.chatbot` | Nyra's status in this chat; `off`, `on`, `quiet <minutes>`, `memory [clear]`, `bond`, `reset`, `voicetest` |
| `.recap [100 \| 2h]` | short summary of recent group chat |
| `.fixgc list` / `.fixgc <group name>` | fix a group the bot can't read (resets its sender keys, then restarts) |
| `.restart`, `.reload`, `.runtime`, `.cleartemp` | housekeeping |

## Writing plugins

Drop a file in `plugins/` (or a subfolder). A plugin opts into natural-language use by adding a `tool` manifest
(`utils/toolManifest.js` documents it); without one it stays prefix-only.

```js
module.exports = {
    name: 'play', aliases: ['song'], description: '...',
    permission: 'USER',                        // 'OWNER' = only you; anything above USER means owner
    tool: {
        natural: true, fast: true, needs: 'text',
        usage: 'play <song name or artist>',   // the call shape the model sees
        does: 'sends a song as an audio track',
        keywords: ['song', 'music', 'listen']  // words that make the model see this tool
    },
    exec: async ({ sock, msg, args, isOwner }) => { /* ... */ }
};
```

- `fast: true`: "nyra play soft and wet" runs the plugin with **no model call**.
- Otherwise the model sees only the few tools whose words appear in the message and answers with `[[do: play soft and wet]]`.
- The model only picks a command; running it goes through the same pipeline as a typed command, so permissions, cooldowns and
  group/private rules apply to the person who asked, never to the bot.

## Customising Nyra

Her whole personality is `utils/chatbot/prompts/nyra.txt` (plus shared rules in `_shared.txt`): edit freely. Her voice is set in
`utils/chatbot/personas.js` or with `CHATBOT_VOICE_NYRA`. Sticker packs for reactions come from Telegram pack names in
`utils/chatbot/packs.json` (needs `TELEGRAM_BOT_TOKEN`).

## Tests

```
npm test
```

## Disclaimer

This uses an unofficial WhatsApp Web library. Automating a personal number can get it banned; use a number you can afford to lose.
