# tabula

A canvas of live cards for research. A board has pages; each page has a title, variables (sliders and choices) and cards. A card is a script whose output (a chart, a table, an image or an HTML page) is shown on the canvas, a text block, or a variable's control (a slider or a select), and every card stands wherever it is placed on the page. When a variable changes, the cards that depend on it run again; HTML cards that bind it get the new value at once, without a rerun. Comments are drawn as boxes over the cards and answered by agents from the command line.

The canvas is [tldraw](https://tldraw.dev) (its licence shows a watermark without a key). The comment model, the cache and the VS Code open path are taken from folio.

## Install

Needs [bun](https://bun.sh) and git; script cards run with any Python 3.

```bash
git clone https://github.com/deng-group/tabula-canvas.git ~/tabula
cd ~/tabula && bun install && (cd web && bun install && bunx vite build)
mkdir -p ~/.local/bin && ln -sf ~/tabula/bin/tabula ~/.local/bin/tabula
bunx playwright install chromium    # comment screenshots and card posters
tabula skill install                # the agent manual, as the skill `tabula`
```

`bin/tabula` runs `src/cli/main.ts` with bun. Comment screenshots and posters use Playwright's Chromium; without it a comment is kept without a screenshot and an HTML card stays live instead of showing a poster.

### Install with an agent

Paste this prompt into a coding agent (Claude Code, Codex or another) on the machine where tabula should run:

```text
Install tabula from https://github.com/deng-group/tabula-canvas and report the outcome of each step.
1. Run `bun --version`. If it fails, install bun with `curl -fsSL https://bun.sh/install | bash` and add ~/.bun/bin to PATH for this shell and in the shell profile.
2. If ~/tabula does not exist, `git clone https://github.com/deng-group/tabula-canvas.git ~/tabula`; if it exists and is this repository, `git -C ~/tabula pull --ff-only`.
3. `cd ~/tabula && bun install && (cd web && bun install && bunx vite build)`; the build must end with web/dist/index.html present.
4. `mkdir -p ~/.local/bin && ln -sf ~/tabula/bin/tabula ~/.local/bin/tabula`; make sure ~/.local/bin is on PATH.
5. `cd ~/tabula && bunx playwright install chromium`. If it fails (no network, missing system libraries), say so and continue: tabula works without it, only comment screenshots and card posters are missing.
6. `tabula skill install` (writes ~/.claude/skills/tabula/SKILL.md); for agents that read ~/.agents/skills also run `tabula skill install --agents`.
7. Check: `tabula --help` prints the verbs and `tabula manual | head -5` prints the manual. Do not start a server; tell me to run `tabula home` to open the default workspace (~/tabula-boards) in the browser.
```

## Workspaces and projects

A workspace is a folder of boards, after folio's: `tabula.json`, and `boards/` holding each board's folder, either directly or inside a project folder (`boards/<project>/<board>/`, the project's name as typed in `project.json`). One server serves the whole workspace: the home page at `/` lists the projects, then the boards in no project, like a file manager (Up and a breadcrumb, search by title or token, sort by last edit or by name, Move, Archive), and each board lives at `/<token>/`, an 8-hex token made once and kept when the board moves. A board folder outside any workspace is served alone.

```bash
tabula home                                         # the default workspace ($TABULA_HOME, else ~/tabula-boards), opened on your device
tabula init lab --title "Lab"                       # a workspace of your own
tabula project create "NEB bands"
tabula new --title "CO2 hop" --into neb-bands       # a board in a project (the workspace's server running)
tabula board move --into neb-bands | --out          # run inside the board's folder
tabula board archive | unarchive
tabula boards                                       # every board: token, title, project, archived
```

## Use

```bash
tabula new boards/neb --title "NEB bands"
cd boards/neb && tabula serve --open                  # start the server, open it in your browser through VS Code
tabula page add bands --title "Four bands"
tabula var add image --number 0,20,1 --value 0 --x 0 --y 400 --w 520 --h 64   # the variable and its slider card
tabula card add energy --script energy.py --x 0 --y 0 --w 520 --h 360 --depends image
tabula card add viewer --script viewer.py --x 560 --y 0 --w 520 --h 360 --bind image
tabula text add note --text "Barrier from the CI-NEB image" --x 0 --y -80 --w 520 --h 60
tabula var set image 12
tabula watch                                          # one JSON line per comment or reply you write
tabula comment reply <id> --text "done: widened the table"
```

`tabula --help` lists every verb. Every refusal says what was wrong and the command that fixes it, and exits 2.

## A card script

The script gets one JSON object on stdin:

```json
{"variables": {"image": 12}, "page": "bands", "card": "energy", "out_dir": "/…/.tabula/cache/<key>", "board_dir": "/…/neb"}
```

`variables` holds only the variables the card depends on. The script writes any file it shows into `out_dir` and prints one last stdout line:

| Output | Last stdout line |
|---|---|
| A chart, drawn in the browser by Observable Plot (SVG; scatter, line and bar series on shared axes, sloped reference lines, LaTeX labels; see the skill) | `{"chart": {"kind": "line", "x": {"label": "NEB image", "data": [0, 1, 2]}, "y": {"label": "E (eV)"}, "series": [{"label": "CO2", "data": [0, 0.4, 0.1]}], "lines": [{"x": {"$var": "image"}}]}}` |
| An image (png, svg, jpg) | `{"image": "picture.png"}` |
| An HTML page | `{"html": "index.html"}` |
| A table | `{"table": {"columns": ["band", "barrier_eV"], "rows": [["CO2", 0.41]]}}` |

Each run is a new process with the board's Python (`"python"` in `board.json`, else `$TABULA_PYTHON`, else `python3`), with the card's folder as the working directory, stopped after the card's `timeout` (300 s by default). Outputs are cached by the card, its script bytes and the values it depends on, so returning to a value already seen shows the result at once. A failed run keeps the last good output and shows the error on the card.

Charts are chart cards, never Python plots: importing a plotting library and saving a figure costs seconds on every run, while a chart card's script runs once and its reference lines (`{"$var": name}`) follow the variable in the browser. `kind` is `line`, `scatter` (series of `points: [{x, y}]`) or `bar`; axes take `label`, `min`, `max`, `log`.

An HTML card with `bind` receives every change of the bound variables as a message, and once on load:

```js
addEventListener("message", (event) => {
  if (event.data?.board === "variables") show(event.data.values.image);
});
```

### Posters: HTML cards load only while they are used

A page of many viewers would exceed the browser's limit of about 16 live WebGL contexts, so an HTML card (a script card with `{"html": ...}`, a `--html` card, an HTML embed) keeps its iframe only while it is worth one:

- By default the warm-up of every card is off, so a page of many viewers stays within the limit. Turned on for a page (the right panel's settings, "Warm up every card on this page"), every HTML card of that page is live. With it off:
- The iframe is mounted only when the card is on screen (plus half a viewport around it), at least 200 screen pixels wide, and wanted: the pointer is over the card or within 120 screen pixels of it (at once), it was clicked into, or the warm-up woke it. The warm-up wakes the cards on screen one every 80 ms once the board stops moving, nearest the pointer first, keeping at most six live besides the ones the pointer is near, so a viewer is usually live before the pointer reaches it. A card outside that range mounts no iframe and no image.
- A card's output is served from a folder named by the hash of what made it, so the browser may keep it (`immutable`, a week): a frame put to sleep and woken again, or prefetched while the card is near the screen, loads from the browser's cache.
- The server sends every frame page gzipped, and moves each inline script or style of 32 KB or more out of it into the board's shared files, `.tabula/shared/<sha256>.js|css`, served at `/<token>/shared/<sha256>.js|css` (`immutable`). Every cavitas viewer carries the same 2.5 MB of code, so twenty viewers download it once, not twenty times, and only their own structure data each.
- Otherwise a poster, a PNG of the card, stands in at the same size and place. The server renders it in headless Chromium from the card's own HTML at the size of the card's body, with the bound variables posted in as the browser does, whenever the output (or the embedded file) or the card's size changes. It is kept beside the output, `.tabula/cache/<key>/poster-<w>x<h>.png` (embeds: `.tabula/posters/`), and served at `/<token>/posters/<page>/<card>.png`; a card whose poster cannot be made (no Chromium) stays live while it is on screen.
- A live card stays live, touched or not, while at least half of it is in view and that part fills a tenth of the screen. Otherwise, after the pointer has left (4 s), it returns to its poster.
- The poster a card returns to is a picture of its own last view, kept until the output changes. Just before the frame unmounts the browser posts `{"board": "snapshot"}` to it; a frame that answers `parent.postMessage({board: "snapshot", png: canvas.toDataURL()}, "*")` within 250 ms has that picture shown. Without an answer the browser copies the frame's drawn canvases (in its shadow roots and same-site frames too) over the server's poster; it takes this copy every second while the frame is live, since a card that has left the screen is no longer drawn, unless the frame has said it answers by posting `{board: "snapshots"}` to its parent once it is ready (a cavitas export does). Each copy of another frame's canvas holds GPU memory the browser frees late: sixty live viewers copied every second grew it by about 100 MB a second. Every HTML page served to a card frame starts with a script that asks WebGL to keep its drawn buffer (`preserveDrawingBuffer`), so a canvas can be read at any time; a WebGPU canvas cannot, and the server's poster shows in its place.
- A card whose height has not been measured yet in this browser tab (not `fixed`) is mounted once, to measure it, and goes back to its poster after the measurement is steady.
- `tabula settle` keeps every frame live, `tabula shot` every frame near the shot, so measuring, shots and comment screenshots show the live content. The read-only address works the same way as the editor.

## The board on disk

```
board.json                          {"title", "pages": [page ids], "python"?}
pages/<page>/page.json              {"title", "variables": {name: {"type": "number", "min", "max", "step", "value"} | {"type": "choice", "options", "value"}},
                                     "stacks"?: {name: {"gap", "cards"?: [stored order]}}, "arrows"?: {id: {"from", "to", "label"?}},
                                     "groups"?: {id: {"cards": [card ids], "title"?}},
                                     "threads"?: [{"id", "title", "groups": [group ids or ids of cards in no group]}], "threadsAt"?: {"x", "y"}}
pages/<page>/cards/<card>/card.json {"title", "x", "y", "w", "h", "script", "depends", "bind", "timeout",
                                     one kind at most: "text"? (Markdown; "source"? a .md file it follows), "control"?, "embed"? (an address or
                                     an absolute file path), "button"? (its label), "section"?, "cite"? (any citation form),
                                     and "link"?, "collapsed"?, "fixed"?, "step"?, "stack"?}
pages/<page>/cards/<card>/card.py   the script (only a script card has one)
references.bib                      optional: BibTeX keys that citations on this board may use
files/                              files dropped or pasted on the board
.tabula/                            server record and log, output cache, comments with their screenshots,
                                    trash/ (pages and cards removed), shots/ (tabula shot), citations.json (resolved, at the workspace root)
```

A workspace's `tabula.json` may name a paperbank library, so a cited paper the library holds opens its PDF from the board:
`"paperbank": {"command": "<paperbank CLI>", "library": "<data root>/library"}` (or `TABULA_PAPERBANK_COMMAND` and
`TABULA_PAPERBANK_LIBRARY`).

## Layout

- A card takes the height of its content: the browser measures an HTML page, a table, an image, a text block, a paper or a
  link preview and the server stores the height. A chart, a control, a button, a section and a PDF keep theirs; `--fixed`
  keeps any card's, and `tabula check` reports a fixed card whose content is cut off.
- The page grid: every board has `"grid": {"columns": 12, "column": 96, "gutter": 24, "margin": 12, "row": 8}` in `board.json` (`tabula migrate-grid` puts an older board on it, snapping every card and reporting any it could not place without landing on another). Column k starts at x = 12 + 120 k; widths are column spans (3: 336, 4: 456, 6: 696, 8: 936, 12: 1416 are the standard ones); every y and height is a multiple of 8. An agent's box (`card add`, `card set`, `apply`, `var add`) snaps to it, its width to the nearest standard span, and is refused if it would overlap a card: the refusal names the cards, the nearest free cell of the same size and the `tabula space` command that makes room. A plan is checked as a whole before anything is written. The user's drags and resizes snap to it too (the board's columns show faintly while a card moves) but may overlap; such a card is stored with `"placed": "user"` and `check` lists its overlaps apart, not as defects. After Tableau's tiled and floating items, Grafana's `gridPos` and react-grid-layout's collision rules (see Design references); the decision and its sources are in the Research repository's plan 40.
- `tabula space --at <card> --right N` moves every card and section whose left edge is at or right of the card's right edge and whose rows meet its rows N columns right; `--down N` moves every card at or below its bottom whose columns meet its columns N rows down; `--at col:N` (the left edge of column N, 1 the first) and `--at row:N` (y = 8 N) move everything past the line. A moved section takes its cards. Nothing outside the band moves, and the browser offers it as one undo step.
- Reflow stays inside its container. When a card grows or shrinks, only the cards of its own section below it move (the section grows into free space below itself), or the rest of its stack; a card that merely shares its width elsewhere never moves. A card with no room to grow keeps its height, scrolls inside its cells, and `check` reports it `cut-off` with the `tabula space` command that frees it; it grows as soon as the room is there. (A board whose `board.json` has no grid still moves the page-level cards below a card that changed height, as before.)
- A stack is a column: its cards sit one under another, `gap` apart (24), in their stored order (`stacks.<name>.cards`, written by `stack set`, `arrange` and a drag within the column; a card added without a place goes last), at the x of the first card. The order is never read back from y, so moving the head card moves the whole column and puts no member above its heading. Dragging
  a card within its column changes its place; dragging it out takes it out of the stack. `arrange` makes columns of the
  selected cards, each card into the shortest column (a masonry layout).
- A group is cards that select and move together, as grouped objects in a slide editor: a click on any member selects the
  whole group, a drag moves every member, a double-click on a member enters the group (Escape leaves it). Ctrl/Cmd+G
  groups the selected cards, Ctrl/Cmd+Shift+G ungroups them, and the selection bar has Group and Ungroup buttons.
  A card is in at most one group, a group holds at least two cards, and a card removed from the board leaves its group.
  CLI: `tabula group add <id> <a,b,c> [--title T]`, `group rm <id>`, `group move <id> --x X --y Y`; a plan lists
  `"groups": [{"id", "cards", "title"?}]` per page and `--prune` dissolves the groups it does not list.
- Threads (`tabula thread add <id> --title T [--after THREAD | --first]`, `thread set <id> --title T`, `thread rm <id>`, `thread move <id> --after THREAD | --first`) turn a page into columns along x, each a topic or subtopic with its title as a header above it. Along y a thread holds an ordered list of items: a group, or a card in no group (a group of one). The server places everything: an item's frame fits around its cards, which keep their places relative to each other; items stack down the thread `24` apart; a thread is as wide as its widest item and threads sit `48` apart. A card that grows inside a group pushes only the cards of that group below it that share its width; the group's frame grows and only the items below it in the same thread move. A push never crosses into another thread, and widening an item moves the threads to its right. The order (thread order, item order) is stored in `page.json`, never read from y. A page without threads keeps free placement; a card in no group on a threaded page is a group of one, adopted at the foot of the last thread when no thread lists it, and a thread-placed card refuses `--x`/`--y` (`tabula card set <id> --thread T [--after ITEM]`, `group add ... --thread T [--after ITEM]`, `group move <id> --thread T [--after ITEM]` place it). Removing a thread hands its items to the thread before it. A plan lists `"threads": [{"id", "title", "groups": [...]}]` per page in order; `--prune` removes the threads it does not list. `tabula outline` shows thread, group and card; `tabula check` reports no overlap between items laid out by threads. In the browser a dragged group or card follows the pointer while the items around it slide, animated, to where the layout would put them; letting go saves the place. A thread header dragged sideways reorders the threads. Alt+Left/Right moves the selected group to the previous or next thread, Alt+Up/Down moves it within its thread. References: [Figma auto layout](https://help.figma.com/hc/en-us/articles/360040451373) (frames that hug their content in a stacked flow) and [react-grid-layout](https://github.com/react-grid-layout/react-grid-layout) (live push-aside while dragging).
- `tabula settle` loads each page with nothing culled, so a card far outside the viewport is measured too.
- Moving a section, by a drag or by the CLI, moves the cards inside it. Arrows are tldraw arrows bound to both cards, so they follow the cards.
- A new card is placed `--below` or `--right-of` another, at the foot of a `--stack`, at `--x --y`, or else below every card.

One file per card, so two agents editing two cards never write the same file. The server validates every file at start and refuses a board whose cards name undeclared variables.

## In the browser

| Do | How |
|---|---|
| Select, move, resize | Select tool (V); drag a card by its title bar |
| Pan | Hand tool (H), two-finger scroll, or space-drag |
| Zoom | pinch, Cmd/Ctrl + or −, Cmd/Ctrl 0 for 100%, Shift 1 to fit the cards |
| Write | Text tool (T) and click; double-click a text block to edit it, Esc or a click elsewhere to finish |
| Delete, undo | select cards, then Delete or Backspace; the cards go to `.tabula/trash/cards/`; Cmd/Ctrl+Z brings them back and undoes moves, resizes and text edits, Cmd/Ctrl+Shift+Z redoes |
| Search | Cmd/Ctrl+K or the toolbar's search: cards of every board by title and words, Enter goes there |
| Links | a card with `link` shows a link icon by its title; a button is one big link; a Markdown link whose address is `page/card` moves the board; the address bar names the page and card in view, so Back returns |
| Selection | with cards selected, a bar above the toolbar offers Stack, Arrange, Connect (two cards) and Copy link (one card) |
| Steps | on a page whose cards have `step`, the arrow keys and the toolbar's step buttons walk through them in order |
| Drop and paste | a file dropped or pasted becomes a card where it fell (Markdown a text block, other files an embed); a pasted DOI, doi.org, arXiv or PubMed address a paper; another address an embed; words a text block |
| Popout | a collapsed card shows its title alone; a click opens its output over the cards around it, Escape or a click elsewhere closes it |
| Comment | Comment tool (C), drag a box or click one card, type, Enter or the send button; or the bar at the top of the Comments tab for the whole page; the canvas shows a comment's box only while it is open in the right panel |
| Board | the right panel's Board tab: Queue (agents work it top first; drag to reorder), Answered, Held (agents leave it), Done; drag between columns to park, release, resolve or reopen; a column's header collapses it |
| Pages | the left panel (toggle top left, drag its edge to resize); each page row shows its title alone, with no card count (user, 2026-11-14); click a page, double-click to rename, New page to add, the bin on a row (confirmed with ✓) to delete; a deleted page's folder goes to `.tabula/trash/` |
| Align | dragging or resizing a card snaps it to the page grid (its columns show faintly while the drag lasts) and its edges and centre to the other cards' within 4 screen px, with blue guides |
| Scroll | a two-finger scroll or pinch anywhere on the board moves or zooms the canvas, over HTML cards too; the browser page never scrolls, bounces or swipes back. Over a smart card's drawing (a canvas in an HTML card: a cavitas viewer, a WebGL plot), or wherever the card's page takes the wheel itself, the scroll, the pinch and a right-button drag are the card's, so turning, panning or zooming a structure never moves the board; a scroll that began on the board stays the board's while it lasts (250 ms after its last event). Click into a card to give it the scroll (a blue outline shows it) until the pointer leaves the card or Escape; clicks always reach the card's content. A frame from another site (YouTube, a PDF) has a clear cover until clicked |
| Controls | each variable's slider or select is a card: drag it by its name anywhere; the panel's button puts a missing one back |
| Settings | the gear in the right panel's head opens its options: "Warm up every card on this page" (off by default) keeps every HTML card of the page live, on screen or not; turned off, cards wake as they come into view or near the pointer (remembered per browser and page). "Smart cards keep the wheel and pinch" and "Smart cards keep the right-button drag" (both on) hand those gestures over a viewer's drawing to the card or, off, to the board |
| Read only | `tabula link` prints the board's read-only address, after cavitas's: `/<secret>/<token>/`, one secret per server start, served also on the address your ssh came in on. The server answers only GET there; the page offers Select, Hand and zoom, shows comments without inputs, and its controls do not move. `tabula open --read-only` opens it through VS Code |

## Citations

A code block (`tabula code add <id> --file script.py`, or `--text "<code>" --lang python`) is a text block shown as code: highlighted by [highlight.js](https://highlightjs.org) (BSD-3-Clause) under a caption naming its file (or its title, or its language), following the file as it changes; the language comes from the file's extension or `--lang`. Double-click an inline one to edit it. A press on its text selects text (drag, double-click a word, Cmd/Ctrl+C copies); a press anywhere else on the card (caption, margins, the space after a line) selects, moves and resizes it. A line wider than the card wraps and goes on at its own indentation; the right panel's settings switch wrapping off (remembered per browser), and a long line then scrolls sideways.

A text block is Markdown (lists, headings, tables, code, footnotes, `$math$`) and reads citations in any form:
`[@doi:10.1126/sciadv.ade1473]`, `[@a; @b, p. 5]` (pandoc), a bare DOI or doi.org address, `arXiv:2401.12345`, `pmid:123`,
`PMC123`, `isbn:...`, `wikidata:Q...`, `[@pb:<paperbank id>]`, a key from `references.bib`, or an author-year key
(`[@Evans2022]`) that matches exactly one library paper. Each shows as its author and year; a click shows the full
reference, the DOI, the library PDF and a button that puts the paper on the board; the block ends with its reference
list. Identifiers are resolved with Citation.js (DOI content negotiation, PubMed, Google Books and Open Library, Wikidata)
and kept; nothing is guessed: a key that matches two library papers is refused. `tabula refs [--format ris]` exports
every citation of the board.

## For agents

`skill/SKILL.md` is the agent manual: `tabula manual` prints it and `tabula skill install [--claude|--agents|--dir DIR]` installs it as the skill `tabula` (default `~/.claude/skills/tabula`). `skill/llms.txt` is the short link list.

## Check

`bun test/e2e.ts` and `bun test/workspace.ts` (set `TABULA_PYTHON` to any Python 3) builds a board in a temporary folder through the CLI, drives it in headless Chromium and prints one line per check: rendering, controls as cards, charts and their live reference lines with no rerun, reruns, binding, dragging, the pages panel, zoom, pinch, trackpad pan over cards and frames, the page never scrolling, a click handing a card the scroll, text blocks, Markdown and citations, code blocks following their file, content height and the cards below moving, a smart card keeping the wheel and the right button, the page grid (snapping, refused overlaps, a plan passing through an overlap, `space` by card and by line, reflow inside a section, a section moved with its cards, a cut-off card growing once room is made, a user's drag snapping and overlapping, `check`'s near-miss, gap, crosses-section and one-line off-screen, `migrate-grid`), posters of 42 WebGL cards (served, warm-up of the cards on screen, the panel's setting that warms every card of a page, hover mounts a live frame, a card leaving the screen returns to the poster, a large card in view stays live, a sleeping card shows its own last view, regenerated on a new output, settle and shot still live), popouts, buttons and Back, search, delete and undo, `outline`, `check`, `apply`, comments with screenshots, `watch`, reload, stop.

## Design references

- Cards of every media handled alike, boards within boards, columns: Muse ([Muse for Mac](https://allume.com/memos/2022-03-muse-for-mac/)), Milanote ([cards, columns, lines](https://scarebear.org/blog/milanote-one-of-my-favourite-finds-in-2020/)).
- Drop anything onto a zooming canvas, PDFs and web pages in place: Kosmik ([Ness Labs interview](https://nesslabs.com/kosmik-featured-tool), [Kosmik vs Milanote](https://www.kosmik.app/blog/kosmik-vs-milanote)).
- Sections, arrows between cards, global search, a card's location on a whiteboard, citations back to the source: Heptabase ([fundamental elements](https://wiki.heptabase.com/fundamental-elements), [interface logic](https://wiki.heptabase.com/user-interface-logic)).
- One card one concept, expand for details, the whole card clickable: [Cards design pattern](https://ui-patterns.com/patterns/cards).
- Citations from any identifier to a formatted reference: [Citation.js](https://citation.js.org/) (Willighagen, PeerJ CS 2019).

## Why chart cards use Observable Plot

Chosen on 2026-11-26 against the needs of a manuscript figure (the nature-figure skill): mixed series kinds on one pair of axes, a solid `y = x` line beside scatter points, small markers and a small legend, log axes, error bars and shaded bands, left and bottom spines only with no grid, Arial at 7 to 11 pt, and LaTeX in labels. MUI X Charts could not draw a sloped reference line beside a scatter series and set large markers and legends.

| Library | Fit |
|---|---|
| Observable Plot (chosen) | Marks layer freely on shared scales (dot, line, area, bar, rule, link, custom render functions); output is SVG with editable text, like the SVG-first export the figure skill asks for; log scales, error ticks, no grid by default; ISC licence |
| uPlot | Fastest canvas charts, but built for time series; no free layering of scatter and sloped lines; canvas output |
| Plotly.js | Broad scientific coverage and WebGL for very large scatters, but a 3 MB bundle and its own house look |
| Vega-Lite | Declarative grammar with layering, but a second JSON language to learn and a heavier runtime |

References: [Observable Plot marks](https://observablehq.com/plot/features/marks), [Observable Plot scales](https://observablehq.com/plot/features/scales), [uPlot](https://leeoniya.github.io/uPlot), [TanStack charts comparison](https://tanstack.com/charts/latest/docs/comparison), [Plotly.js alternatives](https://lightningchart.com/blog/7-best-plotly-js-alternatives-in-2026-faster-lighter-no-context-limits/).
