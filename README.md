# tabula

A canvas of live cards for research. A board has pages; each page has a title, variables (sliders and choices) and cards. A card is a script whose output (a chart, a table, an image or an HTML page) is shown on the canvas, a text block, or a variable's control (a slider or a select), and every card stands wherever it is placed on the page. When a variable changes, the cards that depend on it run again; HTML cards that bind it get the new value at once, without a rerun. Comments are drawn as boxes over the cards and answered by agents from the command line.

The canvas is [tldraw](https://tldraw.dev) (its licence shows a watermark without a key). The comment model, the cache and the VS Code open path are taken from folio.

## Install

```bash
cd ~/tabula && bun install && (cd web && bun install && bunx vite build)
ln -s ~/tabula/bin/tabula ~/.local/bin/tabula
```

`bin/tabula` runs `src/cli/main.ts` with bun. Comment screenshots use Playwright's Chromium (`bunx playwright install chromium`); without it a comment is kept without one.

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
| A chart, drawn in the browser by MUI X Charts | `{"chart": {"kind": "line", "x": {"label": "NEB image", "data": [0, 1, 2]}, "y": {"label": "E (eV)"}, "series": [{"label": "CO2", "data": [0, 0.4, 0.1]}], "lines": [{"x": {"$var": "image"}}]}}` |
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

## The board on disk

```
board.json                          {"title", "pages": [page ids], "python"?}
pages/<page>/page.json              {"title", "variables": {name: {"type": "number", "min", "max", "step", "value"} | {"type": "choice", "options", "value"}},
                                     "stacks"?: {name: {"gap"}}, "arrows"?: {id: {"from", "to", "label"?}},
                                     "groups"?: {id: {"cards": [card ids], "title"?}}}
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
- When a card grows or shrinks, the cards below it that share some of its width move by the same amount, so the gaps stay
  as they were. A shrink moves them up only as far as no other card allows.
- A stack is a column: its cards sit one under another, `gap` apart (24), in order of y, at the x of the top card. Dragging
  a card within its column changes its place; dragging it out takes it out of the stack. `arrange` makes columns of the
  selected cards, each card into the shortest column (a masonry layout).
- A group is cards that select and move together, as grouped objects in a slide editor: a click on any member selects the
  whole group, a drag moves every member, a double-click on a member enters the group (Escape leaves it). Ctrl/Cmd+G
  groups the selected cards, Ctrl/Cmd+Shift+G ungroups them, and the selection bar has Group and Ungroup buttons.
  A card is in at most one group, a group holds at least two cards, and a card removed from the board leaves its group.
  CLI: `tabula group add <id> <a,b,c> [--title T]`, `group rm <id>`, `group move <id> --x X --y Y`; a plan lists
  `"groups": [{"id", "cards", "title"?}]` per page and `--prune` dissolves the groups it does not list.
- Moving a section moves the cards inside it. Arrows are tldraw arrows bound to both cards, so they follow the cards.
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
| Align | dragging or resizing a card snaps its edges and centre to the other cards' within 4 screen px, with blue guides while the drag lasts; hold Cmd/Ctrl to place it freely |
| Scroll | a two-finger scroll or pinch anywhere on the board moves or zooms the canvas, over HTML cards too; the browser page never scrolls, bounces or swipes back. Click into a card to give it the scroll (a blue outline shows it) until the pointer leaves the card or Escape; clicks always reach the card's content. A frame from another site (YouTube, a PDF) has a clear cover until clicked |
| Controls | each variable's slider or select is a card: drag it by its name anywhere; the panel's button puts a missing one back |
| Read only | `tabula link` prints the board's read-only address, after cavitas's: `/<secret>/<token>/`, one secret per server start, served also on the address your ssh came in on. The server answers only GET there; the page offers Select, Hand and zoom, shows comments without inputs, and its controls do not move. `tabula open --read-only` opens it through VS Code |

## Citations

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

`bun test/e2e.ts` and `bun test/workspace.ts` (set `TABULA_PYTHON` to any Python 3) builds a board in a temporary folder through the CLI, drives it in headless Chromium and prints one line per check: rendering, controls as cards, charts and their live reference lines with no rerun, reruns, binding, dragging, the pages panel, zoom, pinch, trackpad pan over cards and frames, the page never scrolling, a click handing a card the scroll, text blocks, Markdown and citations, content height and the cards below moving, popouts, buttons and Back, search, delete and undo, `outline`, `check`, `apply`, comments with screenshots, `watch`, reload, stop.

## Design references

- Cards of every media handled alike, boards within boards, columns: Muse ([Muse for Mac](https://allume.com/memos/2022-03-muse-for-mac/)), Milanote ([cards, columns, lines](https://scarebear.org/blog/milanote-one-of-my-favourite-finds-in-2020/)).
- Drop anything onto a zooming canvas, PDFs and web pages in place: Kosmik ([Ness Labs interview](https://nesslabs.com/kosmik-featured-tool), [Kosmik vs Milanote](https://www.kosmik.app/blog/kosmik-vs-milanote)).
- Sections, arrows between cards, global search, a card's location on a whiteboard, citations back to the source: Heptabase ([fundamental elements](https://wiki.heptabase.com/fundamental-elements), [interface logic](https://wiki.heptabase.com/user-interface-logic)).
- One card one concept, expand for details, the whole card clickable: [Cards design pattern](https://ui-patterns.com/patterns/cards).
- Citations from any identifier to a formatted reference: [Citation.js](https://citation.js.org/) (Willighagen, PeerJ CS 2019).
