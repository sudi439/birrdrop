# BirrDrop Video Studio — Brand & Editing Style Guide (`style.md`)

Default visual, pacing, caption, and audio rules for all short-form videos produced for **BirrDrop** (`@BirrDropBot`) — Ethiopia's Telegram Mini App and web storefront for instant digital subscriptions (ChatGPT Plus, Gemini Pro, Canva Pro, Netflix, Spotify) and game top-ups (PUBG Mobile, Free Fire, Mobile Legends) paid in **ETB** via **Telebirr** and **CBE**.

---

## 1. Output Format & Technical Spec

- **Aspect Ratio & Resolution:** `9:16` vertical — `1080x1920`
- **Frame Rate:** `60fps`
- **Target Duration:** `15–35 seconds` (high-retention short-form pacing for TikTok, Instagram Reels, YouTube Shorts, and Telegram)
- **Container & Codec:** MP4 (`libx264`, `yuv420p`, CRF `18–20`, `aac` 192 kbps @ 48 kHz, `+faststart`)
- **Output Directory:** `export/`

---

## 2. Visual Identity (Flat Dark-Mode)

BirrDrop videos follow a strict **flat dark-mode** design language:

- **Primary Surface / Background:** `#121214`
- **Elevated Card Surface:** `#18181b` (only when framing UI callouts or price badges)
- **Borders:** Crisp `1px` solid borders (`#2a2a2e` or `rgba(255, 255, 255, 0.10)`)
- **Primary Accent:** `#ff4d2e` (BirrDrop red-orange — CTAs, key caption highlights, badges, cursor/tap highlights)
- **Typography Colors:** `#ffffff` (primary text), `#a1a1aa` (secondary labels)
- **Strict Rules:**
  - **Zero** neon glows, bloom, outer-glow shadows, or glassmorphism blur overload.
  - **Zero** cluttered gradients or rainbow text effects.
  - Sharp, high-contrast geometry, generous padding, and clean alignment.
- **Fonts:**
  - Headlines / Callouts: `Bricolage Grotesque` (ExtraBold 800 / SemiBold 600)
  - Captions / UI Copy: `Instrument Sans` (Bold 700 / SemiBold 600)
  - Amharic / Ethiopic Copy: `Noto Sans Ethiopic` (Bold 700)
- **Brand Assets:** Stored in `assets/` (synced from `client/public/images/brand/`).

---

## 3. Captions (Whisper-Synced)

- **Sync Engine:** OpenAI Whisper word-level timestamps (`--word_timestamps True`).
- **Style:** Bold, uppercase or title-case, high-contrast white (`#ffffff`) with a crisp dark outline or flat `#121214` 1px-bordered pill for readability over bright footage.
- **Display Mode:** Word-by-word (or tight 2–3 word bursts with active-word highlight).
- **Safe Zone Placement:** Centered horizontally, positioned inside the vertical platform safe zone (avoiding TikTok/Reels right-hand icon rail and bottom description overlay — keep text within `x: 90px–990px`, `y: 1080px–1380px`).
- **Accent Highlights (`#ff4d2e`):** Automatically highlight high-signal keywords:
  - Payment & currency terms: `Telebirr`, `CBE`, `ETB`, `Birr`
  - Speed & trust terms: `Instant`, `Seconds`, `No Card`, `No USD`, `Verified`
  - Brand & product terms: `BirrDrop`, `@BirrDropBot`, `ChatGPT Plus`, `Gemini Pro`, `Canva Pro`, `Netflix`, `Spotify`, `PUBG`, `Free Fire`, `Mobile Legends`, plus all ETB prices.

---

## 4. Pacing, Structure & Audio

### Pacing Structure (15–35s)
1. **Hook (`0.0s – 2.0s`):** Immediate visual + spoken hook addressing a real Ethiopian buyer pain point (e.g., paying for ChatGPT Plus or PUBG UC without an international Visa/Mastercard) or showing an instant price/delivery moment. No slow intros or logos first.
2. **Demo / Proof (`2.0s – 25.0s`):** Fast, snappy jump cuts (`1.5–3.0s` per beat) showing the product, BirrDrop Mini App selection, Telebirr/CBE checkout, and instant delivery. Strip all dead air and loading pauses.
3. **CTA End Card (`last 2.0s`):** Hard cut to the clean 2-second `@BirrDropBot` end card.

### Voiceover
- **Default:** Clean, natural **Edge TTS** voiceover (e.g., `en-US-AndrewNeural` or `en-US-GuyNeural` for English; `am-ET-AmehaNeural` / `am-ET-MekdesNeural` for Amharic) sped up subtly (`+5%` to `+10%`) for crisp short-form energy.
- **Custom Override:** If a user-provided voiceover file exists in `raw-videos/` or `assets/`, use it instead of Edge TTS.

### Sound Effects (SFX) & Mix
- `whoosh` — scene transitions and card slide-ins (subtle, `-14 dB` to `-18 dB`)
- `pop` — price tags, feature badges, and key callouts (`-12 dB` to `-16 dB`)
- `click` — UI taps inside BirrDrop Mini App screen recordings (`-14 dB` to `-18 dB`)
- Voiceover normalized to `-14 LUFS` peak `-1.5 dBTP`; any background bed ducked to `-24 dB` to `-28 dB` under speech.

---

## 5. Mandatory End Card (Last 2 Seconds)

Every video MUST end with a clean **2.0-second** flat dark-mode end card:
- **Background:** Solid `#121214`
- **Card Frame:** Centered flat container with `1px solid #2a2a2e` border
- **Logo:** BirrDrop mark/wordmark from `assets/`
- **Primary Handle:** `@BirrDropBot` in crisp white with `#ff4d2e` accent badge/pill (`Open on Telegram`)
- **Subline:** `Pay in ETB via Telebirr & CBE · Instant Delivery`

---

## 6. Studio Workspace Layout

| Folder | Purpose |
| --- | --- |
| `raw-videos/` | Screen recordings of BirrDrop, gameplay clips (PUBG, Free Fire, MLBB), raw footage, and optional custom voiceovers |
| `style-reference/` | Reference TikToks / Reels to analyze for pacing, hooks, cut rhythm, and layout |
| `assets/` | BirrDrop logos/marks, product icons, fonts, and SFX (`whoosh`, `pop`, `click`) |
| `export/` | Final rendered `1080x1920` 60fps MP4 videos ready to publish |

---

## 7. Production Toolchain

- **HyperFrames** — Declarative HTML/CSS/JS video composition & rendering (`npx skills add heygen-com/hyperframes`)
- **FFmpeg** — Trimming, concat, audio mixing, loudness normalization, final 1080x1920 60fps encoding
- **OpenAI Whisper** — Word-level caption transcription & timestamp alignment
- **Edge TTS** — Fast, free neural voiceover synthesis (English & Amharic)

---

## 8. Preset: "SaaS Motion Ad" (Voiceover-Free / Sound-Ready)

Derived from frame-by-frame motion analysis of `style-reference/` (Mrkuz-style fintech motion ad, excluding TikTok outro) and adapted to BirrDrop's flat dark-mode identity (`#121214`, crisp `1px` borders, `#ff4d2e` accents, zero neon glows).

### Format & Pacing
- **Duration:** `12–16 seconds` (default `14.0s`), `1080x1920`, `60fps`
- **Beat Cadence:** Crisp `2.0–2.5s` chapters on a tight beat grid; zero dead holds; kinetic continuity between beats (zoom-through, iris/scale punch, blur-swap — never slide-deck fades).
- **Audio Mode:** **No Edge TTS voiceover** by default — crisp UI SFX (`whoosh`, `pop`, `click`) timed 1 frame after transitions/cards so the export pairs cleanly with trending TikTok/Reels audio (or an optional bass-drop beat bed).

### Typography & Kinetic Headlines
- **Scale:** Large centered display headlines (`64–78px` `Outfit` ExtraBold 800, tight `-0.03em` tracking, `1.04` line-height), strictly 2 short lines max inside the 9:16 safe zone.
- **Accent Rule:** Exactly one punch phrase per headline highlighted in `#ff4d2e` (e.g., *"Zero hassle."*, *"No problem."*, *"One bot."*, *"In ETB."*).
- **Entrance:** Word-by-word kinetic focus-in (`opacity: 0 → 1`, `filter: blur(8px) → 0px`, `y: 12px → 0`, `0.18s` `power4.out`, `0.09–0.13s` word stagger). Once landed, headlines stay dead still until the transition out.

### Motion Signatures & Components
1. **High-Contrast Problem Cut (`2.0s`):** Deep `#0d0d10` canvas with 5–7 drifting dark notification/error cards (`#18181b`, `1px solid #2a2a2e`) at staggered depth planes (`blur(1px–3.5px)`, `opacity: 0.45–0.75`, subtle `±3°` tilt, slow diagonal drift) framing a crisp foreground headline.
2. **3D-Tilted Smartphone Hero Reveal (`2.5s`):** Flat dark-bezel smartphone mockup (`perspective(1400px)`) gliding in from `rotateY(-18deg) rotateX(10deg) rotateZ(-4deg) translateY(80px)` → hero settle (`rotateY(-6deg) rotateX(3deg) rotateZ(-1.5deg)`) → smooth zoom-in straightening into the Mini App UI (`power3.inOut`). Zero neon halos.
3. **Stacked Category Cards (`2.5s`):** Overlapping `1px`-bordered dark-mode cards (`#18181b` / `#121214`, `#ff4d2e` active border/accent bar) fanning with tight spring damping (`back.out(1.35)`), pairing real product thumbnails (`client/public/images/`) with crisp blur-swap titles.
4. **Staggered Rounded Payment / Status Cards (`2.5s`):** Horizontal rounded list rows (`border-radius: 16px`, `1px solid #2a2a2e`) gliding upward sequentially (`y: 38px → 0`, `blur(6px) → 0`, `power4.out`, `0.16s` stagger) with crisp right-aligned `#ff4d2e` status badges and tactile `click` / `pop` SFX.
5. **Logo & Pill CTA Outro (`2.5s`):** Crisp kinetic reveal of `birrdrop-logo-dark.svg` (`clip-path` wipe + `scale: 0.92 → 1.0`, `power4.out`), clean subtitle, and a full-pill `#ff4d2e` CTA button (`border-radius: 999px`, bold `#121214` ink for high AA contrast) reading `"Open @BirrDropBot"`.
