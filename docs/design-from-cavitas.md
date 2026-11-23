# The cavitas tokens tabula adopted

This file records the exact values tabula's board chrome (`web/src/styles.css`) takes from cavitas, and where each
came from. The authority is cavitas's own stylesheet and spec, never this file: a value changed there and not here is
wrong.

- `~/cavitas/web/src/styles.css` — the single source of truth for the panel (the `@theme` block and the `:root` glass
  block, plus the component rules below).
- `~/cavitas/spec/design/design.md` — the prose that names each token and its role (the "Tokens" tables).
- `~/cavitas/web/src/ui/controls-actions.tsx`, `controls-rows.tsx` — the button/row component skins.
- `~/cavitas/web/src/settings-rows.css` — the settings row and the search-field transition.
- `~/cavitas/web/src/panels/Panel.tsx` — the panel header and the tab-switch keyframe.

## Colours

All ink is a translucent black of the *active* ink, not a fixed grey, so it sits on frosted glass over whatever the
canvas happens to be. Values copied from `~/cavitas/web/src/styles.css` `@theme` (lines 13–40):

| Token | Value | Taken as tabula's |
|-------|-------|-------------------|
| `--color-ink` | `#000000` | `--ink` |
| `--color-ink-muted` | `#666666` | `--ink-muted` |
| `--color-ink-faint` | `#8f8f8f` | `--ink-faint` |
| `--color-icon` | `#1d1d1f` | icon glyphs |
| `--color-surface` | `#ffffff` | `--paper` |
| `--color-raised` | `#ffffff` | `--raised` |
| `--color-ash` | `#f1f1f1` | `--ash` (selected icon button, current row) |
| `--color-whisper` | `rgb(0 0 0 / 0.04)` | `--whisper` (hover fill) |
| `--color-line` | `rgb(0 0 0 / 0.12)` | `--line` (borders, dividers) |
| `--color-line-soft` | `rgb(0 0 0 / 0.07)` | `--line-soft` (quiet divider) |
| `--color-line-strong` | `rgb(0 0 0 / 0.24)` | `--line-strong` (interactive edge) |
| `--color-focus` | `#000000` | focus ring |
| `--color-danger` | `#a12b26` | `--danger` |

Tabula keeps its own board-canvas colour `--canvas: #f6f6f4` (the tldraw ground is tabula's, not the panel's), and its
own `--ok` green for the "answered" state, which cavitas has no equivalent for (cavitas spends colour on chemistry
only; tabula's Board tab needs one state colour and keeps its existing `--ok`).

## Typography

From `~/cavitas/web/src/styles.css` `@theme` (lines 41–43) and `design.md` "Tokens — Typography":

- Sans: `--font-sans: "OpenAI Sans", "SF Pro Text", "Segoe UI Variable Text", "Segoe UI", Inter, system-ui, sans-serif`.
- Mono: `--font-mono: "SF Mono", "Cascadia Code", "JetBrains Mono", ui-monospace, monospace`.
- Body: `13px / 1.5 / -0.01em`, weight 400. Nothing in the panel above 13px; no weight above 500 in the panel
  (`design.md` "Do not use weight 600 or heavier anywhere in the panel"). `font-feature-settings: "calt" on, "liga" on`.
- Numbers: 12px mono, `tabular-nums`.
- Captions (section titles, column heads): 10px uppercase, 0.06em, weight 500, faint ink.
- Notes: 11px, faint ink.

## Shape, depth

From `~/cavitas/web/src/styles.css` `@theme` (lines 45–50) and the `:root` glass block (lines 55–82):

| Token | Value | Used for |
|-------|-------|----------|
| `--radius-xs` | `4px` | focus ring |
| `--radius-sm` | `6px` | a card inside the panel (threads, tasks, messages, columns) |
| `--radius-lg` | `12px` | an opaque popover card |
| `--radius-xl` | `24px` | the pane itself, the floating toggles |
| controls | `9999px` | every pill button, the comment input |
| `--glass-fill` | `rgb(255 255 255 / 0.74)` | floating glass (toolbar, toggles, the confirmation pill) |
| `--glass-edge` | `rgb(0 0 0 / 0.09)` | the hairline a floating surface wears |
| `--glass-blur` | `28px` | floating glass blur |
| `--glass-lift` | `rgb(0 0 0 / 0.02) 0 4px 6px 0, rgb(0 0 0 / 0.05) 0 0 2px 0, rgb(0 0 0 / 0.06) 0 16px 48px -12px, inset 0 0.5px 0 0 rgb(255 255 255 / 0.35)` | the one shadow, on floating glass only |
| `--panel-fill` | `rgb(255 255 255 / 0.62)` | the two panes |
| `--panel-blur` | `64px` | the two panes |

The pane is frosted with `saturate(220%)`; floating glass with `saturate(180%)`. `-webkit-backdrop-filter` is written
before the unprefixed property, and an `@supports` fallback sets an opaque surface where backdrop-filter is missing
(`styles.css` `.glass`, `.panel-pane`, lines 205–225, 684–712).

## Motion

From `~/cavitas/web/src/styles.css` `:root` (lines 77–81) and `design.md` "Tokens — Shape, motion and depth":

- `--ease: cubic-bezier(0.16, 1, 0.3, 1)` — the panel's exponential ease-out (quick to leave, slow to land, no overshoot).
- `--dur-fast: 120ms` — a control answering (hover, pressed).
- `--dur: 200ms` — a section opening.
- `--dur-slow: 300ms` — reserved; not used by the panels.

What moves and what fades:

- **Panel open/close.** Cavitas's own pane is *not* transitioned — `Panel.tsx` says "Nothing here is transitioned: the
  panel is a control surface", and `.panel-pane` carries no `transition` (styles.css line 684). The pane flips its
  `transform` and `visibility` at once. Tabula's panels keep a slide so the canvas never jumps: `transform` and
  `visibility` over `--dur` with `--ease` — the panel's own ease and the section-opening duration, both taken from
  cavitas. Nothing is laid out again; the tldraw canvas and its camera stay put.
- **Tab switch.** Cavitas swaps the panel body per keypress, without animating it — `Panel.tsx` says "Nothing is animated: the panel appears and disappears with the keypress". Its `@keyframes tab-in` (opacity 0 → 1 and `translate3d(0, 5px, 0) → none`, `--dur` with `--ease`) is spent on small appearing surfaces (the `Notice`, the save dialog, an export row), never on the tab body. Tabula does the same: the Comments/Board body swaps at once.
- **Rows appearing / a control on hover.** A control held back until its row is hovered or focused is transparent, not
  removed, and fades in over `--dur-fast` with `--ease` (`settings-rows.css` `.setting-pin`; `controls-on-hover.md`).
  The row reserves the column, so nothing moves under the pointer.
- **Hover / focus.** Background `--color-whisper`, text `--color-ink`, over `--dur-fast` with `--ease`. A pressed icon
  button scales to `0.94`; a pressed pill to `0.97`.
- **Reduced motion.** `@media (prefers-reduced-motion: reduce)` sets `animation: none !important` and
  `transition: none !important` — exactly what cavitas's `styles.css` (lines 2303–2310) does, for the reason it gives:
  a 0.01ms duration still transitions, so `none` is the honest reading.

## Buttons, rows, focus, scrollbars

- **Icon button** (`styles.css` `.icon-btn`, lines 233–263): pill, no border, glyph in `--color-icon`, hover
  `--color-whisper`/`--color-ink`, `:active` scale 0.94, `[data-active]` `--color-ash`, disabled opacity 0.35. Size 16
  glyph, stroke 1.75.
- **Pill button** (`controls-actions.tsx` `Button`): `rounded-full px-3 py-1.5 text-xs font-medium`, `quiet` =
  `text-ink-muted hover:bg-whisper hover:text-ink`, `outline` = `border-line text-ink`, `solid` = filled ink (the one
  CTA). Transition `background-color, color, transform` at 150ms with the ease; `active:scale-0.97`.
- **Row** (`controls-rows.tsx` `Row` / `settings-rows.css` `.setting-row`): label left in ink, control right, nothing
  between, `min-h-8`; sections separated by air, never a rule; a 11px faint title above.
- **Focus** (`styles.css` `:focus-visible`, line 113): `outline: 2px solid var(--color-focus); outline-offset: 2px;
  border-radius: var(--radius-xs)`.
- **Scrollbar** (`styles.css` lines 140–165): 10px, thumb `color-mix(in srgb, ink 14%, transparent)` with a 3px
  transparent border, radius 9999px; hover 26%; track transparent. Panels hold the gutter open (`scrollbar-gutter:
  stable`), so a list crossing its pane never narrows the rows.
- **Selection** (`styles.css` line 116): `background: var(--color-ink); color: var(--color-surface)`.
- **No native tooltips** (`tooltips.md`): no DOM `title` anywhere; a control's name is its `aria-label`, and a longer
  word is `aria-description`. Tabula keeps its drawn `data-tip` tooltip for hints.

## Round 2: the redesign made visible

### What round 1 missed (critique of `after.png` against `cavitas-panel.png`)

Round 1 swapped tabula's tokens for cavitas's and added the controls, but it did not change the panel's *structure*,
so the before/after shots read as the same layout. Assessment A (design review; single-context — this session exposes
no sub-agent tool and cannot display the shots, so the critique ran on the two source trees and the measured
filmstrip) found, in priority order:

1. **The panel motion was wrong.** Cavitas's own filmstrip (`cavitas-open-1..4.png`, captured from its built
   `scene.html`) shows the pane opening in one frame — frames 2, 3 and 4 are byte-identical. `Panel.tsx` says it out
   loud: "Nothing here is transitioned: the panel is a control surface". Round 1 gave tabula a 200ms slide; that is
   *not* what cavitas does. The pane floats over the full-bleed canvas, so an instant `transform` + `visibility` flip
   cannot make the canvas jump. **Fixed: the rail and side panel now open and close instantly, like cavitas.**
2. **No hierarchy.** Section labels were 11px faint but not the 10px uppercase opened-up captions cavitas uses
   (`.ws-recent-title`: `10px / 500 / 0.06em / uppercase / --color-ink-faint`); the board title had lost its weight.
3. **Active row did not read.** The current page row used the ash fill but the row itself stayed visually a plain row.
4. **Variables read as text, not values.** The value was a bare mono string; cavitas sets a reading right-aligned in
   mono tabular at 12px (`ROW_FIELD`) beside its name.
5. **The tabs were inverted pills, not a segmented control.** Cavitas's `Segmented` is a whisper track with the chosen
   option lifted on `--color-raised` with a control shadow (`controls-inputs.tsx`), and that is the one control whose
   look the Board/Comments switch must borrow.
6. **The comments empty state and composer were plain text**, not a designed empty state.
7. **The collapse button floated outside the header.** Cavitas groups its header buttons: Home leading, the level's
   name, then the close at the trailing edge, and the floating toggle stands on the same box when shut.

### ui-sdk.dev evaluated (2026-11-24, https://ui-sdk.dev/)

Not used. It is an agent-behaviour SDK (a Next.js site teaching agents to write behaviours — `createResize`,
`createViewport`, `createVirtualizer` — with poster-style demos), not a drop-in component set. Adopting it would add a
worktree-local dependency and still require restyling everything to cavitas's tokens, and its visual language (giant
`text-[15cqi]` headlines, decorative grid backdrops, coloured posters) is the opposite of cavitas's quiet 13px
achromatic panel. The three controls tabula actually needs — a list row with hover actions, a segmented
Comments/Board switch, and a badge for a variable value — are already specified in cavitas's own `controls-*.tsx` and
are hand-written below, so there is nothing for ui-sdk.dev to provide.

### What this round changes (the visible part)

- **Panel header, both panes**: Home leading (rail only), the board/section name at 13px medium ink, and the collapse
  button at the trailing edge inside the header; the floating toggle stays parked on the same box when shut.
- **Section captions**: `10px / 500 / 0.06em / uppercase / --color-ink-faint`.
- **Page rows**: 32px density; the current page keeps the ash fill plus a medium-ink name; copy/delete appear on
  hover/focus in the row's own reserved column, like cavitas's `.setting-pin`.
- **Variable rows**: name left, value right as a mono tabular reading (12px), the "put its control on the canvas"
  button in the reserved column.
- **Comments empty state and composer**: a quiet whisper block with a glyph and a hint line; the composer is cavitas's
  pill field with a solid send.
- **Comments/Board segmented control**: cavitas's `Segmented` (whisper track, `--control-shadow` on the chosen pill).
- **Toast**: the "Copied <token>/<page>" notice uses cavitas's `tab-in` (opacity 0 → 1, `translate3d(0, 5px, 0) → none`,
  200ms `--ease`).
