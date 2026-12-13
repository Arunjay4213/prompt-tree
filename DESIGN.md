# prompt-tree visual design

This file is the visual specification.
The behaviour specification is in `CLAUDE.md`.
The quality bar is the page https://arunjay.dev/blamingo .
prompt-tree uses the same design language: light, precise, quiet, with hairlines, mono labels, and one accent color.

## 1. Principles

1. **One accent.** Black, off-white, warm grays, and orange. No other hue, except the pass and fail colors for status.
2. **Lines, not shadows.** Structure comes from 1px hairlines and spacing. No drop shadows, no gradients, no glow, no blur.
3. **Labels are mono, uppercase, and small.** Content is Geist. Metadata, counts, numbers, statuses and key hints are Geist Mono.
4. **Numbers identify things.** Branches are identified by a path number (`1`, `1.2`, `1.2.1`), never by a color.
5. **Orange means "this is in the output" or "this is happening now".** Clips and live activity. Nothing else is orange at rest.
6. **Black means "selected".** The selected card, the path back to the root, the active tab, the primary button.
7. **Nothing jumps.** Every change of position or size is animated. Nothing appears at a wrong place and then moves.
8. **Every state is designed.** Empty, loading, live, failed, disabled, hover, focus, and overflow each have a deliberate look.

## 2. Tokens

Define these once in `src/index.css` under `@theme` and use them everywhere. Never write a raw hex value in a component.

| Token | Value | Use |
|---|---|---|
| `--color-bg` | `#fdfcfc` | page, panels, cards |
| `--color-surface` | `#f1efec` | canvas background, hover fill, inset areas |
| `--color-fg` | `#09090b` | text, selected borders, primary button |
| `--color-muted` | `#5f5e5a` | secondary text, answer previews |
| `--color-faint` | `#8f8d88` | labels, metadata, placeholder |
| `--color-line` | `#c6c4bf` | borders of cards, panels, inputs |
| `--color-line-soft` | `#e4e2de` | dividers inside a card or list, canvas grid |
| `--color-accent` | `#ff6600` | clips, live indicator, focus ring, primary hover |
| `--color-accent-soft` | `#fff1e6` | background of a clipped row or an "in output" tag |
| `--color-pass` | `#1f7a4d` | "live" dot, saved state |
| `--color-fail` | `#c2410c` | failed turn, destructive hover, "not saved" |
| `--color-panel` | `#141417` | code block background |
| `--color-panel-2` | `#1f1f23` | code block header |
| `--color-panel-line` | `#2e2e34` | lines inside a code block |
| `--color-panel-fg` | `#e9e7e3` | code text |
| `--color-panel-muted` | `#9a9893` | code block label |
| `--radius-cell` | `6px` | buttons, inputs, cards, tags |
| `--radius-panel` | `10px` | code blocks, dialogs |
| `--ease-out-expo` | `cubic-bezier(0.16, 1, 0.3, 1)` | all motion |

Fonts: `@fontsource-variable/geist` and `@fontsource-variable/geist-mono`, imported in `src/main.tsx`.

- `--font-sans`: `"Geist Variable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif`
- `--font-mono`: `"Geist Mono Variable", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`

Global: `-webkit-font-smoothing: antialiased`, `text-rendering: optimizeLegibility`, `::selection` is black on off-white inverted (`background: fg; color: bg`), `:focus-visible` is `outline: 2px solid accent; outline-offset: 2px`.

## 3. Type

| Style | Font | Size / line | Weight | Tracking | Color |
|---|---|---|---|---|---|
| Display (empty state heading) | sans | 44px / 1.05 | 400 | -0.04em | fg |
| Panel title (thread title) | sans | 22px / 1.2 | 500 | -0.02em | fg |
| Reading body (answers) | sans | 15px / 1.6 | 400 | 0 | fg |
| Prompt in panel | sans | 15px / 1.5 | 500 | -0.005em | fg |
| Card title | sans | 13.5px / 1.3 | 500 | -0.005em | fg |
| Card prompt | sans | 13px / 1.4 | 500 | 0 | fg |
| Card answer preview | sans | 13px / 1.45 | 400 | 0 | muted |
| UI text (buttons, list items) | sans | 13.5px / 1.3 | 500 | -0.005em | fg |
| Label | mono | 11px / 1.4 | 400 | 0.12em, uppercase | faint |
| Small label (inside cards) | mono | 10.5px / 1.4 | 400 | 0.1em, uppercase | faint |
| Number (path, counts) | mono | same as its label | 400 | 0.04em, tabular-nums | faint or fg |

Use `text-wrap: balance` on headings and `text-wrap: pretty` on reading text.

## 4. Components

### Icons

Fold = `ChevronsDownUp`, open = `ChevronsUpDown`, fit view = `Maximize`, branch = `GitBranch`, clip = `Paperclip`, delete = `Trash2`, copy = `Copy`. The same action uses the same icon everywhere (top bar, thread header). The one exception is the card header on the canvas, whose fold control is a single chevron that rotates.

### Buttons

- **Primary**: height 34, padding 0 14, radius 6, background fg, text bg, 1px fg border. Hover: background accent, border accent, text fg. Transition 150ms.
- **Secondary**: same size, transparent, 1px line border, text fg. Hover: border fg.
- **Ghost / icon button**: 28 by 28, radius 6, icon 15px stroke 1.5, color muted. Hover: background surface, color fg. Active state (toggled on): color fg, or accent for the clip toggle.
- **Destructive**: a secondary button whose hover border and text are `fail`.
- Disabled: opacity 0.4, `cursor: not-allowed`, and a tooltip that says why.
- Key hints sit inside or beside buttons as mono small labels, for example `ENTER`.

### Tag

Height 22, padding 0 8, 1px line border, radius 6, mono 10.5px uppercase tracking 0.1em, color muted. Optional 6px dot before the text.
The "in output" variant: background accent-soft, border accent, text fg.

### Tooltip, dialog, popover

Use Radix primitives (`@radix-ui/react-tooltip`, `@radix-ui/react-dialog`, `@radix-ui/react-popover` as needed). Never use `title` attributes, `window.confirm`, or `window.alert`.

- Tooltip: background fg, text bg, mono 10.5px uppercase tracking 0.08em, padding 5px 8px, radius 6, 400ms open delay, 6px offset.
- Dialog (confirm delete): centered box, background bg, 1px fg border, radius 10, corner ticks, overlay `rgba(9,9,11,0.25)`. Title 18px weight 500, body 14px muted, buttons right-aligned: secondary Cancel, destructive confirm.
- Conflict bar layout: when the canvas column is wide, the message is on the left and the two buttons on the right; when it is narrow, the message takes the full width and the buttons sit on a row below it. Nothing overlaps at any width from 320px.
- Conflict bar (a save was refused because the conversation changed elsewhere): a full-width strip at the top of the canvas column, under the top bar, background `bg`, bottom hairline in the fail color, a 6px fail dot, the message in UI text, and two small buttons on the right (secondary and ghost). The top bar save label reads `CONFLICT` in the fail color.
- Toast ("Copied", "Not saved"): bottom center of the canvas, background fg, text bg, mono label style, radius 6, slides up 8px and fades, leaves after 1.8s.
  A long toast wraps, centered, and stays 16px inside the canvas on each side.

### Corner ticks

The Blamingo signature: a small L mark just outside each corner of a box (7px long, 4px outside, 1.5px, color fg).
Copy the `.ticks` rule from the Blamingo stylesheet.
Use it on exactly three things: the selected card on the canvas, the empty-state prompt box, and the combined document box in the Output tab.

### Code blocks and markdown

- Fenced code: dark panel (`panel` background, radius 10), a header strip (`panel-2`, bottom line `panel-line`) with the language as a mono label and a Copy icon button on the right, code in mono 12.5px / 1.55, color `panel-fg`, horizontal scroll inside the block, never wider than the column.
- Syntax colors: a restrained theme. Keywords `#ff9d5c` (soft orange), strings `#b9d7a8`, comments `panel-muted`, numbers and literals `#e9c98a`, everything else `panel-fg`.
- Inline code: mono 0.9em, background surface, radius 4, padding 1px 5px.
- Headings inside answers: weight 500, tight tracking, sizes 20 / 17 / 15. Lists with comfortable spacing. Links underlined with `line` color, underline turns accent on hover.
- Tables: hairline cells (`line-soft`), header row in mono small label style. A table always fits the width of its column when it can: cells wrap their text, numbers and short values do not break, and no column is wider than it needs. Only when the columns cannot fit at 96px each does the table scroll horizontally inside its own box, and then a faint fade at the right edge shows there is more.
- Blockquotes: 2px fg left bar, muted text.

## 5. Layout

Full window, no page scroll. Three columns separated by 1px `line` hairlines. All backgrounds are `bg` except the canvas.

```
┌──────────────┬───────────────────────────────────────────┬──────────────────────┐
│ Sidebar      │ Top bar (48px)                            │ Tabs (48px)          │
│ 248px        ├───────────────────────────────────────────┤ THREAD   OUTPUT 3    │
│              │                                           ├──────────────────────┤
│              │ Canvas                                    │ Panel body           │
│              │                                           │ 460-760, resizable   │
│              │                                           │ 380 to 70% of window │
│              │                                           ├──────────────────────┤
│              │                                           │ Composer             │
└──────────────┴───────────────────────────────────────────┴──────────────────────┘
```

- The sidebar can be collapsed with a button in the top bar (it slides out, 250ms). The state is remembered.
- Reading mode: a ghost icon button at the right end of the tab strip switches the panel between its normal width and a wide reading width (70% of the window), with a 300ms expo transition. The choice is remembered. In reading mode the text column inside the panel is at most 760px wide and centered, so lines stay a comfortable length.
- The right panel is resized by dragging its left edge (a 6px invisible grab zone; the hairline turns fg on hover and while dragging). The width is remembered.
- Below 1400 wide the sidebar starts collapsed, so the canvas has room for the tree. While the sidebar is not shown, the top bar has a New conversation icon button next to the sidebar toggle.
- Wide layout from 820px. Below 820 (phones, narrow tablets) the compact layout below applies.

### Compact layout (below 820px)

- One column: the top bar, then either the canvas or the panel, filling the rest of the screen.
- A two-option switch at the right of the top bar, `TREE` and `THREAD` (mono small labels; the chosen one fg on `bg` text, the other muted), picks which one is shown. It opens on the tree.
- Tapping a card on the canvas opens its thread (the switch moves to `THREAD`). Sending the first question of a new conversation also shows the thread, so the answer is seen arriving.
- The panel keeps its THREAD / OUTPUT tabs. It has no resize handle and no reading mode.
- The sidebar starts collapsed and slides in over the screen with an `overlay` backdrop; tapping the backdrop, a conversation or New conversation closes it.
- The top bar drops Fold all and Open all, and shows Fit view only with the tree.
- There is no minimap. The composer drops its key hints, and the model picker sits on its own row above the buttons.
- The start box heading is 34px, its key hint label is dropped, and the three steps under it stack.

### Sidebar

- Top (48px, bottom hairline): the mark and the wordmark `prompt-tree` (sans 15px weight 500, tracking -0.01em). The mark is a small tree glyph drawn with 1.5px lines and filled dots, like the Blamingo diagrams: one dot on the left, lines with right angles to three dots on the right, the middle one orange.
- A full-width primary button "New conversation" with a plus icon and the key hint, and under it a full-width small ghost button "Import chats" (`FileUp` icon) that opens the import dialog.
- Label `CONVERSATIONS`.
- List rows, 1px `line-soft` divider between rows: title (UI text, one line, ellipsis), below it a mono small label `6 THREADS · 2H AGO`.
  Active row: a 2px fg bar on the left edge and background surface. Hover: background surface.
  On hover a ghost trash button appears at the right; it opens the confirm dialog.
  An imported conversation names its source before the time: `CHATGPT · OCT 28`.
  A row whose conversation is in conflict shows a 6px fail dot and `CONFLICT` in the fail color in place of the time; a failed save shows `NOT SAVED` the same way.

### Top bar

The bar degrades in a fixed order as it gets narrower, and nothing ever overflows or overlaps: first the counts label is dropped, then the mode tag shortens to its dot and one word, and only then is the title cut, while the save state becomes a colored dot with a tooltip. The title is shown in full whenever the counts are shown, and keeps at least 120px. The sidebar toggle and the three icon buttons are always fully visible.

Left: sidebar toggle, then the conversation title (UI text 14px weight 500; click to edit in place, Enter saves, Escape cancels).
Middle-left after the title: a mono label with counts, for example `6 THREADS · 14 TURNS`.
Right: save state as a mono small label (`SAVED`, `SAVING`, or `NOT SAVED` in fail color), then ghost buttons: Fold all, Open all, Fit view.
In demo mode or no-key mode a tag sits before the save state (`DEMO MODE`, or `NO API KEY` with the fix in its tooltip).

## 6. Canvas

- Background `surface` with a line grid: 1px `line-soft` lines every 24px (the Blamingo hero panel look). The grid pans and zooms with the content.
- Zoom range 0.35 to 1.5. Pan by dragging the background or two-finger scroll. Zoom with pinch or Ctrl+scroll.
- Bottom-left: a vertical control group (zoom in, zoom out, fit) as joined ghost buttons in a `bg` box with a `line` border.
- The React Flow attribution stays on (hiding it prints a console warning in development). It is restyled as a quiet mono small label in faint color with no background, 8px inside the top-right corner of the canvas.
- Bottom-right: a minimap, 160 by 110, `bg` background, `line` border, cards as `line` rectangles, the selected card fg, the viewport as a 1px fg outline. No colored mask. It is shown only while some card is outside the view: with the whole tree on screen it would only cover cards.

### Card

Width 380. Background `bg`. Border 1px `line`. Radius 6. No shadow.

```
┌────────────────────────────────────────────┐
│ 1.2   Thread title here              3  ⌄ │  header, 40px
├────────────────────────────────────────────┤
│ 01  What about using sqlite instead?       │  turn row
│     Answer preview in muted text that     ●│  ● = port where a branch leaves
│     clamps after four lines of text...     │
├╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌┤  line-soft divider
│ 02  And how does that scale?               │
│     ...                                    │
└────────────────────────────────────────────┘
```

- **Header** (padding 0 12, bottom hairline `line-soft` when open): path number as a mono number in faint (`ROOT` for the root thread), the title (card title style, one line, ellipsis), then on the right the turn count as a mono number, a `+3 HIDDEN` tag when branches are hidden (click shows them), and the fold chevron ghost button (rotates 180 degrees, 200ms).
- **Asked by a coding agent**: a card whose question came from a coding agent (MCP `ask_in_branch`) shows a `Bot` icon (15px, stroke 1.5, `muted`) right after its path number, with the tooltip `ASKED BY <AGENT> THROUGH MCP`; in overview mode the same icon at 12px sits after the path number.
  When an open tab receives such a branch, a toast says `<agent> added a branch: <title>`.
- **Turn row** (padding 10 12): a 24px left gutter with the turn index as a mono number (`01`, `02`), then the prompt (card prompt style, max 2 lines) and the answer preview (plain text with markdown stripped; max 4 lines, or 6 lines when it is the card's only turn, so a one-turn card fills its minimum height with text instead of a blank band).
  Hover: background `surface` at 50% and two ghost buttons (clip toggle, branch) appear at the right end of the prompt's first line. That space is always reserved, so text never sits under a button.
- **Clipped turn**: a 2px accent bar on the left edge of the row, the turn index in accent, and the clip toggle always visible in accent. If the turn has excerpt clips, a small "in output" tag `2 EXCERPTS`.
- **Live turn**: instead of the preview while waiting, a mono small label `THINKING` with three dots that pulse in sequence. While streaming, the preview shows the last four lines of the text and a 6px accent dot pulses next to a `WRITING` label.
- **Stopped turn**: the preview plus a mono small label `STOPPED`.
- **Failed turn**: a mono small label `FAILED` in fail color and the error message in muted text, max 2 lines.
- **Port**: where a branch leaves a turn, a 7px filled circle sits centered on the card's right border at that row (fg when on the selected path, `faint` otherwise).
- **Folded card**: header only (40px). If it contains clips, a small accent square and the clip count appear before the turn count. If it has a live turn, the accent pulse dot appears there too.
- **Empty new branch**: dashed 1px `line` border, header shows the path number and `NEW BRANCH`, body is one line of muted text: "Write the first prompt in the panel."
- Card borders stay at least one screen pixel wide at every zoom level.
- **Selected card**: border 1.5px fg and corner ticks. Do not change the card's size when selected (compensate the border so nothing shifts).
- **Cards on the path to the root** (ancestors of the selected card): border 1px fg.
- **Hover on a card that is not selected**: border `faint`.
- Cards never get dimmed, with one exception: a rejected branch fades to 45% (face and overview), and is at full strength on hover and while selected. It is never hidden.
- **Branch state**: after the title, a chosen card shows a 12px check and `CHOSEN` (small label, fg); a rejected card a 12px cross and `REJECTED` (small label, muted). The tooltip holds the reason. In the overview look the check or cross sits in the label row.
  A ghost flag button before the fold chevron opens the state menu (Mark as chosen, Mark as rejected, Reopen); it shows on card hover, while its menu is open, and always on touch screens.

### Placement

- Columns: card width 380, column gap 72. Rows: at least 24 between cards in the same column.
- A branch card's header center lines up with the port of the turn it leaves from when there is room, so the first branch of a turn is joined by one straight horizontal line. Otherwise it sits 24 below the card above it and the edge steps down.
- When a conversation opens, the view shows the whole tree from its top left corner with 48px of margin (16px on a canvas narrower than 600px), at the largest zoom up to 0.8 that fits it, and never below 0.35. A small tree opens at 0.8; a wide tree on a narrow canvas opens in overview mode with every card on screen. If the saved selection is still off screen, it is brought into view.
- Fit view (the button) fits the whole visible tree, zoom between 0.35 and 1.

### Overview mode (zoom below 0.55)

Turn text is unreadable when zoomed far out, so below 0.55 zoom every card switches to an overview look with the same outer size:
the body text is hidden and the thread title is shown in large type (sized so it reads like 13px on screen, max 2 lines with an ellipsis, weight 500) under its path number, with the clip count and live dot if any.
An open card is never shorter than 200px, so even at zoom 0.35 every open card has room for that label row and two title lines; a folded card or a new empty branch shows its title on one line.
Switching between the two looks is a 150ms cross-fade, and it never changes the layout.

### Edges

- Orthogonal lines with rounded corners (step edges, corner radius 8), never curves.
- 1.5px, color `line`. On the selected path: fg. The path edges are drawn above the others.
- An edge starts at the port of the turn it branches from and ends at the middle of the left side of the child card's header.
- Lanes: a straight edge needs no vertical part. Every other edge turns down inside the gap between the two columns. Each port that has stepped edges gets its own vertical lane there, so edges from different turns never share a vertical line. The topmost port takes the rightmost lane and each lower port the next lane to the left (this order makes crossings impossible). Lanes are 8px apart and stay at least 12px away from both columns; with many lanes the spacing shrinks to fit.
- When a branch is created, its edge draws in from the port to the card (stroke dash animation, 400ms expo) and the card fades in and rises 8px (300ms expo).

### Motion on the canvas

- Card position changes: 350ms expo on the transform.
- Card height changes while streaming are immediate (text grows naturally), and the cards below follow with the position animation.
- A new or newly selected card that is outside the view is brought into view by a smooth pan (400ms), without changing the zoom. After a conversation has opened, the whole tree is never refit unless the user presses Fit view.
- With `prefers-reduced-motion: reduce`, all of this is instant.

### Keyboard on the canvas

When focus is not in a text field: Left goes to the parent card, Right to the first branch, Up and Down to the previous and next sibling (or the nearest card in the same column), Enter focuses the composer, `F` folds or opens the selected card, Escape clears the selection.

## 7. Right panel

### Tabs

A 48px strip with a bottom hairline. Two tabs as mono labels: `THREAD` and `OUTPUT`. The Output tab shows the clip count as a mono number after the word; when a clip is added the number flashes accent once (600ms).
The active tab is fg with a 1.5px fg underline that sits on the hairline. The inactive tab is faint, fg on hover.

### Thread tab

Padding 24px left and right.
Three zones: a fixed header (generation picker, title, actions) with a bottom hairline, a scrolling body (the whole conversation the thread sees), and the composer fixed at the bottom.
Selecting a thread shows its latest turn: if that turn fits in the body, the body is scrolled to the bottom; if it is taller than the body, its first line (the `YOU` label) is placed a small gap below the top of the body.
When that tall turn is a branch's first own message, the branch's generation header row is placed at the top instead, so it is clear where the branch starts and that earlier messages are above.
A branch with no turns of its own yet shows the message it branched from, from its `YOU` label, a small gap below the top of the body.
The header is always visible.

1. **Generation picker** (branches only; the root shows its path label `ROOT` here): one ghost button with the path number as a mono small label, the card title (truncated) and a chevron.
   It names the generation whose section is at the top of the body and changes as the body scrolls.
   When the body is scrolled to its end, or does not scroll at all, it names the branch itself.
   It opens a menu (Radix dropdown, same styling as the model picker menu) with one row per generation, root first: path number, title, `This branch` on the last row, and the message count.
   The generation in view is checked.
   Choosing a row puts that generation's header at the top of the body at once.
2. **Title**: panel title style. Click to edit in place. Below it a row of small secondary buttons with icons and text: Fold (or Open), Hide branches (or Show branches), Merge into parent, and Delete (destructive) pushed to the right. Disabled ones explain why in a tooltip.
3. **Generations** (branches only): the body shows the whole conversation the branch sees, as one continuous scroll.
   A generation is one card on the path: the root first, then each ancestor, then the branch itself.
   Each ancestor generation shows the messages it passes on as model context, in full, with the same prompt, label row and markdown answer as the branch's own turns, never clamped or dimmed.
   Every generation starts with a 48px header row: the path number as a mono small label, the card title (13.5px, weight 500, truncated), the message count in muted, and at the right a text button `Open card` that selects that card.
   The branch's own header says `This branch` after the title and has no button.
   A `line-soft` hairline separates generations.
   On an earlier message the only actions are Add to output (on the label row and under the answer), Copy, and Add to output on a text selection; each clip belongs to the card that owns the message.
4. **Turns**. Each turn:
   - A label row: the turn index and `YOU` as a mono small label.
   - The prompt (prompt-in-panel style).
   - A label row: the model name as a mono small label, and when live an accent pulse dot with `THINKING` or `WRITING`, and a small secondary Stop button on the right. For a finished answer the right side of this row holds two icon buttons, Add to output and Branch. The row sticks to the top of the scrolling body while its answer is in view (background bg, bottom hairline `line-soft` only while stuck), so these two actions are always reachable while reading a long answer.
   - The answer as markdown (reading body).
   - An action row under the answer: ghost buttons with text, mono small label style: `ADD TO OUTPUT` (becomes the "in output" tag `IN OUTPUT` with a check icon when clipped; click removes), `BRANCH`, `MOVE TO A NEW BRANCH` (not on the first turn), `COPY`. The row is faint at rest and fg on hover of the turn. On the last turn it is always fg.
   - If the turn has excerpt clips: a tag `2 EXCERPTS IN OUTPUT`.
   - Branch per option: when the answer has options (only when its prompt asked for alternatives, see `CLAUDE.md`), a block under the answer and above the action row: the label `BRANCH PER OPTION`, then one row per option as a ghost row button (corner arrow, the option number as a mono number, the option title, truncated to one line), and a small secondary button `Branch all` at the end of the label row. An option that already has a branch shows that branch's path number and links to it.
   - If branches leave from this turn: a list of links under the action row, one per branch: a small corner arrow, the path number as a mono number, and the branch title. Click selects that branch.
   - 28px of space and a `line-soft` hairline between turns.
   - Failed turn: a box with a 1px fail border: label `FAILED`, the message, and two small buttons: Retry (secondary) and Remove (ghost).
5. **Selection bar**: when the user selects text inside an answer, a small bar appears just above the selection: background fg, radius 6, text buttons in bg color separated by hairlines: `Add to output`, `Branch with selection` and `Use in branch`.
   Inside an earlier message it has `Add to output` and `Use in branch`. At 390px wide all three fit.
   It disappears when the selection collapses.
   It must not steal the selection when clicked (use mousedown preventDefault).
6. **Auto-scroll**: while an answer streams, the body stays pinned to the bottom only if the user was already at the bottom. If they scrolled up, do not move the view; show a small ghost button `JUMP TO LATEST` above the composer.

### Composer

- A top hairline, padding 16px 24px.
- A textarea with no border of its own inside a box with a 1px `line` border, radius 6; the box border turns fg when focused (no outline ring inside). Text 15px. Grows with the content up to 40% of the panel height, then scrolls. Placeholder in muted: "Write a message..." or, for a new branch, "First message of this branch...".
- Under the box, one row: on the left, when the panel is at least about 560px wide, a mono small label `SHIFT+ENTER NEW LINE`; on the right the secondary button "New branch" with the key hint `CTRL+ENTER` inside it and the primary button "Send" with the key hint `ENTER` inside it.
- The row must never wrap or cut text at any panel width from 380 to 720. At narrow widths the left label is dropped first.
- Ask each: when the last answer has options, a third button sits left of "New branch": secondary, labelled `Ask each` with the option count as a mono number and the key hint `CTRL+SHIFT+ENTER`. It needs text. Its tooltip lists the option titles it will split across. While the rewrite request runs, the box is disabled and the left label reads `SPLITTING ACROSS 2 OPTIONS` with the accent pulse dot. When the typed text refers to each option, Ask each takes the primary look and Send the secondary look.
- With three buttons the row must still never wrap: as the panel narrows, the key hints inside the buttons are dropped first (Ask each, then New branch, then Send), then the model picker shrinks to its minimum; at 380 all three buttons and the picker fit on one row.
- "New branch" is enabled even when the box is empty (it then creates an empty branch). "Send" needs text; when the box is empty its tooltip says "Type a message first".
- For an empty thread there is one primary button, "Send".
- When the thread is busy, the box is disabled and its placeholder says "Waiting for the answer..." (the left label says `WAITING FOR THE ANSWER` when there is room). When the last turn failed, it says `RETRY OR REMOVE THE FAILED TURN FIRST`.

### Model picker

- Shown in the composer row, on the left, in place of the `SHIFT+ENTER NEW LINE` label, and in the start box's bottom row. Hidden when only one model is available.
- A ghost button: the model name as a mono small label in fg, with a small chevron. It opens a menu (Radix dropdown): models grouped under a mono small label per provider, the current one marked with a check, each row the model name in mono 12px. Menu box: background bg, 1px line border, radius 6, no shadow, max height 320 with its own scroll.
- The row must never wrap at any panel width from 380 to 720: a long model name truncates with an ellipsis inside the button (max width about 40% of the row).
- On a turn, the answer's label row shows the model name where it used to say `LUNA` (mono small label, uppercase). Turns saved before models were recorded show `ASSISTANT`.
- The Output tab's Combine section shows the same picker next to the Combine button.
- The `CLAUDE CODE` group has one muted 12.5px line under its label, at most 260px wide, before its rows: "Your own Claude Code, on your Claude plan. Each answer starts a claude process, so it begins a few seconds later than with an API key." No other provider has such a line.

### Output tab

1. Label `FINAL OUTPUT` and, when there are no clips, an empty state: a short heading (18px weight 500) "Nothing collected yet" and two lines of muted text that explain the two ways to add a clip, with the two icons shown inline.
2. **Clip list**, drawn as bordered cells (top and bottom hairlines, `line-soft` between). Each cell:
   - Left: a drag handle (six dots, faint, fg on hover) and the position as a mono number (`01`).
   - Top line: the branch path number and thread title as a mono small label, and a tag `EXCERPT` for excerpts.
   - The text as plain text, 13.5px, clamped to 3 whole lines, with a `Show more` text button that shows the full rendered markdown.
   - On hover, on the right: ghost buttons Move up, Move down, Remove.
   - Click on the label line selects the clip's card and brings it into view on the canvas.
   - Drag to reorder with `@dnd-kit/sortable`: the dragged cell gets a 1px fg border and background bg, the others move smoothly.
3. A secondary button "Copy clips" under the list.
4. **Combine**: label `COMBINE`, a textarea box like the composer with the placeholder "Optional: how should these be combined?", and a primary button "Combine into one document". While it runs the button becomes a secondary Stop.
   Left of the model picker: the secondary button `Pick points first` (with points: ghost `Discard points` and small secondary `Split again`); the primary button says `Combine 7 points` while ticked points are used.
   Under the row, a text button `Show what will be sent` with the rough token count; open, it lists each call (`COMBINE`, `SPLIT INTO POINTS`) with its size and the exact system prompt and message in mono 12px on surface, at most 200px with its own scroll.
   **Points**: label `POINTS` with `7 OF 9 TICKED` and `Tick all`, then bordered groups, one per topic: the topic in 13.5px weight 500 with `Tick topic` / `Untick topic`, then one labelled check box per point (the box on the first line), the point in 13.5px and `FROM 1, 2` as a small label. While splitting: a line box with the accent dot, `SPLITTING INTO POINTS`, Stop and skeleton lines. A failed split: a fail-bordered box with the reason.
5. **Combined document**: a box with corner ticks, padding 20px, the markdown rendered as reading body. Above the box a label row: `COMBINED DOCUMENT` and the status (`WRITING` with the accent dot, `STOPPED`, `FAILED` in fail color), and on the right ghost buttons Copy, Download and Print or save as PDF.
   Each part ends with a `line-soft` hairline and a row: `FROM` and one 30px text button per source branch (path number as a mono small label, the title in 13px, truncated); a click selects the card and brings it into view. A part whose source changed shows a 6px fail dot and `MAY BE OUT OF DATE` in the fail color.
   Above the box, when a source changed: a surface box with one sentence naming the branches and how many parts may be out of date, and a small secondary `Combine again`.
6. **Decision record** (once a branch is chosen or rejected): label `DECISION RECORD` with `1 CHOSEN · 1 REJECTED · 2 OPEN QUESTIONS`, the record as markdown in a line box (accent border and an `IN OUTPUT` tag when added), then the labelled check box `Add to the output` and a small secondary `Copy record`.
7. **Export the tree**: label, one muted line, small secondary buttons `Tree as Markdown` and `Tree as JSON Canvas`.

### Import chats

- **Dialog**: the confirm dialog's box, 640px wide, aligned near the top. Title `Import chats`; the steps replace each other inside the same box.
- **Choose**: one muted paragraph (what happens, and that the file never leaves the browser), then one line per app on how to get its export, between hairlines, with file names in mono 12px. Problems with the last file are listed in the fail color. Buttons: Cancel (secondary), `Choose file` (primary, `FileUp`).
- **Reading / importing**: a live dot with one line (`Reading the file`, `Importing 12 of 40 chats`) and the file name or a short note in mono 12px under it.
- **List**: one muted line with the counts (`45 ChatGPT chats, 19 with branches.`), a search field with a `Search` icon, then the labelled check box `All` (all matches) with `N CHATS PICKED` as a small label on the right, then rows on `line-soft` hairlines: a 16px check box, the title (UI text, one line, ellipsis), and a small label row `OCT 28 · 15 MESSAGES · ⑂ 4 BRANCHES`, where the branch count is fg with a 12px `GitBranch` icon. A chat imported before is drawn muted with `ALREADY IMPORTED` and cannot be picked; those rows sit at the bottom. The list scrolls inside the dialog (at most 46vh). Chats with branches come first and start picked. Buttons: `Choose another file` (secondary) and `Import N chats` (primary, disabled with a reason while nothing is picked).
- **Done**: one line with what was imported and what was already there; Close (secondary) and `Open <title>` (primary).

### Send to a coding agent

- **Entry**: a ghost icon button (`SquareTerminal`) in the top bar before Fold all, wide layout only (the compact top bar has no room); it is drawn active while select mode is on. The Output tab has a small secondary button `Send to coding agent` next to Copy clips, also when nothing is collected.
- **Select bar**: a full-width strip under the top bar, laid out like the conflict bar (one row when the column is at least 760px wide, otherwise the buttons on a row below), background bg, bottom hairline in accent, a 6px accent dot, `N cards selected` in UI text, the output switch, and on the right Clear (ghost), Cancel (secondary) and `Send to coding agent` (primary, disabled with the reason while nothing is picked).
- **Cards in select mode**: a 16px check box before the path number (also in the overview look). A picked card has an accent line and an accent-soft header, like a clipped turn, because it goes into what is sent. The turn count is hidden and, on a card with visible branches, a ghost `Select branch` button takes its place.
- **Check box**: 16px, radius 4, 1px line border; on: accent fill with a 12px check in fg. A labelled check box is one button: the box and a 13px sentence-case label, 30px tall, surface on hover.
- **Dialog**: the confirm dialog's box, 640px wide, aligned near the top so switching agents never moves it. `TASK` box (like the Combine box), `CONSTRAINTS` box (one row, grows), `PREVIEW` label with the size as a mono label (`3,834 CHARACTERS · ABOUT 959 TOKENS`), the document in mono 12px on surface, at most 200px with its own scroll, the output switch, then `AGENT` and a three-way switch (opencode, Claude Code, Other agent) styled like the compact Tree / Thread switch, with the target's folder field and buttons under it. `Back to selection` closes it.
- **Sent**: a pass dot with a mono label (`SENT AS CONTEXT`, `AGENT STARTED`, `FILE WRITTEN`), a title, a line that says what happened, label and value rows on hairlines, and the command in a dark code box with a Copy button. **Failed**: a box with a fail border, `FAILED` and the reason.
- **Not configured**: on the opencode tab, a surface box with `NOT CONFIGURED` and one line on how to set it up.

### Project conversations

- **Tie**: on the start screen, an action button `FolderPlus` `Project folder` after the model picker; in the composer row, the same icon as a ghost icon button after the model picker. Both show only when a coding agent is set up or in demo mode. They open a 520px dialog like the send dialog: title, one paragraph on what the agent can and cannot do, a `Folder` field in mono 13px, a fail box with `NOT TIED` and the server's reason, and `Cancel` and a primary `Tie to folder`. Once the agent has answered, the field is read-only with one muted line saying why, and the buttons are `Untie` (ghost, left) and `Close`.
- **Tied**: the composer row (and the start box) shows a ghost button in place of the tie button: a `FolderCode` icon in muted and the folder's last name in 13px weight 500 (the start box adds a mono `READ-ONLY` label). The model picker beside it lists only the agent's models (no ticks: a project conversation is answered by its agent alone) and gives way first when the row is narrow. Its tooltip gives the full path.
- **Answer**: the label row shows the model and the usage like any answer. Under it, before the answer, a muted mono small label with a 12px `Lock`: `OPENCODE AGENT · READ-ONLY`, or `CLAUDE CODE AGENT · READ-ONLY` when Claude Code answered (the agent's name as people write it, never its id) (its tooltip says what the agent could and could not do), then one mono 12.5px muted line per tool call with a 13px icon (`FileText` read, `Search` searched, `FolderTree` listed); a call still running has the pulse dot; a refused or failed call has an `X` and its line in fail, wrapping instead of truncating. A muted 12.5px line says when the session was forked, started from the path's text, or rebuilt because the old one was gone. The answer's tokens show on the label row like any answer's (`8.1K IN · 732 OUT`; a free model reports a cost of zero, so no cost is shown).
- **Context view** of a project card: the description says the agent's session holds the path; the path section is `IN THE AGENT'S SESSION` without Leave out buttons, followed by one muted paragraph on why; the footer says what is sent now (goal, summary and pins, plus the new message) and how much the model reads from the session.
- **Working session**: the first tab of the send dialog's agent switch in a project conversation. A box with an accent border, the label `THE AGENT CAN CHANGE FILES`, what the button does in fg, and one muted line that the planning sessions stay read-only; a `Continue from the session of` select (chosen branches first); a primary `Start working session`. Sent: an accent dot with `WORKING SESSION STARTED`, the session rows and the command box. For a Claude Code card the box text says the fork reads the document and waits, and that the command resumes it in a terminal where the person's own Claude Code settings apply; sent, the label is `WORKING SESSION READY`, the title `Resume it in your terminal`, and the command box is under `RESUME IT IN CLAUDE CODE`. The Output tab's `Send to coding agent` button is `Start working session` in a project conversation and opens the dialog with the output included.

### The agent brings you in

- **Exploration bar**: a full-width strip under the top bar, laid out like the conflict bar (one row from 700px of column width, buttons on a row below when narrower), background bg. Bottom hairline in accent while an agent is waiting or taking a decision (live), else `line`. A pulsing accent dot when live, a muted dot otherwise, a `line` dot when ended.
  A mono small label (`DECISION FOR OPENCODE`, `DECISION SENT TO OPENCODE`, `EXPLORATION ENDED`), the question in 13.5px weight 500 (two lines at most), and one muted 13px sentence that says who is waiting and the last receipt ("Sent 2m ago, seen by opencode 1m ago."). On the right: `End` (secondary, small) and `Send back to agent` (primary, small, only when it can be used). An ended exploration has no buttons.
- **Send back dialog**: the send dialog's box (640px, near the top). `NOTE` box, `INCLUDE CARDS IN FULL (OPTIONAL)` check rows with the path number (in a line-soft box of at most 172px with its own scroll), `WHAT IS SENT` with the size label and the exact text in mono 12px on surface (at most 220px, own scroll), then one muted line saying whether an agent is waiting, Cancel and the primary `Send back to agent` (disabled with the reason while nothing is marked and no note is written).
- **Sidebar**: a row with an exploration waiting shows `AGENT WAITING` with an accent dot, or `YOUR DECISION` with a muted dot, on its own line above the time.
- **Cards** written by an agent for an exploration carry the robot mark with the tooltip "Written by <agent> for your decision".

### Several models and comparing

- **Model picker with ticks** (composer only): a muted line at the top of the menu says "Tick several to send the next message to each of them, one card per model."
  Each row has a 16px check box before the model name; a ticked box is fg with a bg check (black means selected; the accent box is kept for what goes into the output or to an agent).
  A click on the box, or Space, ticks or unticks and keeps the menu open; a click on the name picks only that model and closes it, as before.
  With several ticked the button reads `2 models`, and its tooltip lists them.
  The start box has the same ticking picker, and its button reads `Start with 2` while several are ticked.
  The Combine picker stays a single-choice radio menu that picks the Combine model only.
- **Send to N**: with several models ticked the composer row has one primary button, `Send to 2`, with the key hint `ENTER` (Ctrl+Enter does the same); New branch and Send are not shown.
  Ask each stays visible but disabled, with the reason "Ask each uses one model. Untick the extra models first."
- **Compare entry**: `Compare 2 answers` under an answer that other models also answered (it and its same-message cards), and a `Compare 3` button with the `Columns3` icon in the action row under an answer whose branches can be compared, and a small secondary button with the same label next to `Another branch from the same message` in a branch's header.
- **Compare view**: a Radix dialog inset 24px from the window (full screen in the compact layout), 1px fg border, radius 10, no corner ticks.
  Header: the label `COMPARE 3`, an `Answers` / `Table` switch (styled like the agent switch), a close icon button at the right, and under it the question the cards answer (15px, weight 500, two lines at most) after the parent's path number.
  Under the header a row holds either a `Marked` / `Plain` switch and the legend, or one muted sentence saying why nothing is marked.
  The answers are columns of at least 320px in one scrolling box, so they scroll together; columns are split by `line-soft` hairlines and scroll sideways when they do not fit.
  Each column has a sticky header: path number and title, the model and token label, and two action buttons, `Continue from this one` and `Add to output` (`In output` with the accent-soft background when clipped).
  In a column narrower than 340px the two buttons show their icons only, with the same text in their tooltips, so they stay on one row.
  Answer text is 15px / 1.6, drawn as headings, list items, paragraphs and dark code panels; inline markdown is dropped.
  Text only in this answer: fg on a `surface` band (radius 3, 1px 2px padding). Text also in another answer: `muted`. Code is never marked.
  In the compact layout the columns become one, with a row of tabs (path number and title, the chosen one fg on bg) to switch between answers.
- **Table view**: a centered column at most 1100px wide.
  Editing: a heading, one muted paragraph, `CRITERIA (COLUMNS)` with a `Suggest criteria` button at the right, one 34px input per criterion with a remove icon button, `Add a criterion`, then `WHAT WILL BE SENT` with the request size as a mono label (`1 REQUEST TO DEMO-A · 3,320 CHARACTERS · ABOUT 830 TOKENS`) and the exact request in mono 12px on surface, at most 220px with its own scroll, then the primary `Fill table`.
  While a request runs, the inputs are disabled and the row shows the accent pulse dot with `SUGGESTING CRITERIA` or `FILLING THE TABLE` and a Stop button. A failed fill is a box with a fail border, the reason and `Back to the criteria`.
  The table: a label row (`COMPARISON TABLE · 3 ROWS · DEMO-A`) with `Change criteria`, `Copy` and the primary `Add to output`; a bordered table with the header in the small label style, one row per card (path number and title), cells in 14px that fill with surface on hover and open their card on click, and a faint fade at the right edge while it scrolls sideways.
- **Tokens**: on an answer's label row after the model name, a muted mono small label `1,234 IN · 567 OUT` (plus the cost when the provider reported one that is not zero: `$1.25`, `$0.042`, `$0.0042`, `<$0.0001`; a zero cost is never shown).
The card's sum (what its own answers used, with the breakdown and the cost) is in the tooltip of the header's `Context` button, so the header's first row keeps its room for the card name.
Nothing is shown when the provider reported no usage.
### Context view

- **Entry**: a ghost text button at the right end of the thread header's first row: a `Layers` icon, `Context`, and the rough token count of the next message as a mono small label (`~1.2K`, with `· LONG` past the long-path threshold). Its tooltip gives the exact estimate.
- **Dialog**: the confirm dialog's box, 640px wide, aligned near the top like the send dialog. Title "What the next message sends", the card's path number and title in the description. Sections, each under a mono label with `TOKENS` at the right: `GOAL OF THIS CONVERSATION`, `STARTS FROM A SUMMARY` (when it does), `PINNED FROM OTHER BRANCHES` (when there are pins), and `PATH FROM THE FIRST QUESTION`.
- **Path rows**: grouped by card under a row with the path number and title (`This card` on the open one). Each row: the turn index as a mono number, the prompt on one line and the answer preview on one line in muted, the token count right-aligned as a mono small label, and a fixed-width ghost button `Leave out` or `Bring back` so nothing moves when it toggles. A left-out row has its prompt struck through in muted and the label `LEFT OUT`; a turn without an answer says `NO ANSWER, NOT SENT` and has no button.
- **Pin rows**: "From branch 2 (Title), message 1" in 13px weight 500 (up to two lines), an `ANSWER` or `EXCERPT` tag, the token count, and a ghost `Remove`; the text in muted under it, two lines.
- **Goal**: empty, one muted sentence and a small secondary `Set a goal`; set, the text in 14px with ghost `Edit` and `Remove`; editing, a box like the Combine box with `Cancel` and a primary `Save goal`.
- **Footer**: "Total about N tokens, plus your new message" in 14px weight 500, the count of messages sent in muted, a one-line note that counts are estimates, then a secondary `Clean branch from a summary` on the left and a primary `Done` on the right.
- **Clean branch from a summary** replaces the dialog's content: `WHAT IS SENT` with the size (`3 MESSAGES · ABOUT 621 TOKENS · TO DEMO-A`) and the request in mono 12px on surface (at most 200px, own scroll), `Back to context` and a primary `Write summary`. While writing: the accent pulse dot with `WRITING`, the text growing in a bordered box, and Stop. Then the summary in an editable box (200 to 360px) with its size against the path's, `Write it again` and a primary `Start branch from summary`. A failure shows the fail box with Try again.
- **Use in branch** dialog (560px): the source (path number, card title and message, a tag, three lines of text) in a line-soft box, then `PIN TO` and one 38px row per card in tree order (path number, title); a card that cannot take it is muted with the reason at the right.
- **On the card**: in the header, before the turn count, quiet muted marks: a `ScrollText` icon when the card starts from a summary, `EyeOff` with the count of left-out turns, `Pin` with the count of pins (13px icons, each with a tooltip); the overview look shows the same marks. A card whose context passed the long-path threshold has a last row under a line-soft hairline: "Long path, about 34k tokens. Answers get worse past 32k." in muted 12.5px and a `Start clean` text button.
- **Thread tab of a summary card**: at the top of its own section, a surface box with the label `STARTS FROM A SUMMARY`, an `Open the summarised card` text button with its path number, the summary as compact markdown, and one muted line saying it is sent in place of the conversation above.
- **Use in branch** under an answer: an action button with the `Pin` icon after Copy when the panel is at least 560px wide; narrower, it is the first item of the `...` menu (which earlier messages then also get).

## 8. Empty states

- **No conversation open, or a new empty conversation**: the canvas shows, centered, a box 640px wide with corner ticks: a label `NEW CONVERSATION`, the display heading "What do you want to explore?", a borderless textarea (15px, 3 rows, grows), and a bottom row with the hint `ENTER TO START` on the left and the primary button "Start" on the right.
  Under the box, three columns of small text separated by hairlines, in the Blamingo "steps" style: `01 ASK` "Start with one question.", `02 BRANCH` "Follow side questions in their own cards. Each branch only sees its own path.", `03 COLLECT` "Pick the best parts from any branch and combine them."
  The right panel is hidden in this state, so the start box is centered in the whole area right of the sidebar. When the first prompt is sent, the panel slides in from the right (300ms expo).
- **Loading the conversation list or a conversation**: skeleton rows (surface-colored bars), never a spinner in the middle of the screen, never a blank flash.
- **A conversation failed to load**: a centered message with the reason and a Retry button.

## 9. Quality checklist (every screen must pass)

1. No text is cut off without an ellipsis, and no text overflows its box.
2. Spacing uses the scale 4, 8, 12, 16, 24, 32, 48. Left edges of labels and content line up inside each column.
3. Every interactive element has a hover state, a focus-visible ring, and a tooltip if it is an icon only.
4. Icons are the same size and stroke everywhere (15px, stroke 1.5).
5. No layout shift when hovering, selecting, toggling, or when a scrollbar appears (use `scrollbar-gutter: stable` and thin custom scrollbars in `line` color).
6. No flash of unstyled or mispositioned content on load or when switching conversations.
7. The canvas never shows overlapping cards or an edge running through a card.
8. Long content is handled: a 300-character title, a prompt with no spaces, a 500-line answer, a wide table, a wide code block, 40 cards.
9. The browser console is clean: no errors, no warnings from React, no failed requests.

## 10. Clarity rules

These rules come from the owner using the app for real work.
Where they conflict with an earlier section, these rules win.
The look stays the same (light, hairlines, one accent). What changes is that the app must be easy to use, not only good to look at.

### What mono uppercase is for

- Mono uppercase is for metadata only: who spoke (`YOU`, the model name), counts, path numbers, statuses, key hints.
- Anything a person clicks is sentence case, in the sans font, at 13px or larger, with a hit area at least 30px tall.
- The `faint` color is for decoration only. Text that informs or instructs uses `muted` or `fg`. Nothing clickable is ever `faint`, at rest or otherwise.
- Label sizes go up: label 11.5px, small label 11px.

### Names

| Old name | New name | Tooltip |
|---|---|---|
| Continue | Send | Adds your message to this card. |
| Branch off | New branch | Starts a new card from here. This card stays as it is. |
| Ask each | Ask each | Asks this question about every option, each in its own card. |
| Fold / Open | Collapse card / Expand card | Shows only the title of this card on the map. |
| Hide branches / Show branches | Hide branches / Show branches | Hides every card that comes from this one. |
| Merge into parent | Merge into parent | Puts these messages back into the card they came from. |
| Split off | Move to a new branch | Moves this message and the ones after it into their own card. |

### Composer

- One box, then one row: the model picker on the left; on the right `Ask each` (only when the last answer has options), `New branch`, `Send`.
- `Send` is the primary button. Empty box: `Send` is disabled and looks calmly inactive (surface background, muted text, no opacity trick), and `New branch` stays active.
- No button is ever drawn at reduced opacity. A disabled text button has a surface background, muted text, a `not-allowed` cursor, and a tooltip that gives the reason.
- A disabled icon-only button has no fill and no border change: only its icon, drawn in the `line` color, with the default cursor and no hover effect. It keeps its tooltip that gives the reason.

### Actions on a turn

- Under each finished answer: a row of real buttons, each an icon plus a sentence-case label at 13px, 30px tall, color `muted`, `fg` on hover: `Add to output` (becomes `In output` with a check and the accent-soft background), `Branch`, `Copy`, and a `...` menu that holds `Move to a new branch`. Always fully visible. No fading by hover.
- The sticky label row at the top of the answer keeps its two icon buttons.

### Thread header

- Row 1: for a branch, the generation picker (see section 7); for the root, its path label.
- Row 2: the title (click to rename) and, at the right, one `...` menu button. The menu (Radix dropdown, same styling as the model picker menu) lists: Rename, Collapse card, Hide branches, Merge into parent, Delete branch. Each item has a second line in `muted` 12.5px that explains it in one plain sentence. Items that cannot be used are shown disabled with the reason as that second line.
- For a branch (not the root): under the title, one row with the small secondary button `Another branch from the same message` (it creates an empty sibling branch from the same turn and focuses its composer) and, for a branch with messages, at the right the state switch `Open`, `Chosen`, `Rejected` (styled like the compact Tree / Thread switch, 26px segments). The row wraps when narrow.
  While chosen or rejected, a one-line reason box (32px, line border, fg when focused) sits under that row with the placeholder "Why chosen? Optional, one line" or "Why rejected? ...".
- The old row of four buttons is removed.

### Reading

- The conversation is the main column. The right panel's default width is 44% of the area to the right of the sidebar, never less than 460 and never more than 760, so the canvas keeps the larger part. The person can still resize it from 380 up to 70% of the window, and reading mode jumps to that 70%.
- Reading sizes: answer text 16px with line height 1.65; the prompt 16px weight 500; headings inside answers 22, 19 and 17px; code 13px.
- When a conversation opens, the canvas shows the root card at zoom 0.8 (the canvas is the map; the panel is for reading).

### First-use tip

Under the first finished answer of the first conversation a person ever starts: a small box (surface background, radius 6, no border) with three short lines and a `Got it` button:
"Send adds your message to this card. New branch starts a new card from here, so you can follow a side question without losing your place. Select any text in an answer to branch from it or save it to the final output."
Dismissing it is remembered in the browser and it never shows again.
