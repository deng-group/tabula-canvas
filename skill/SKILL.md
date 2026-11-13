---
name: tabula
description: Build and drive a tabula board: a tldraw mood board of live cards (charts, tables, images, HTML, Markdown text blocks with citations, PDFs, videos, papers, buttons, links, sections, arrows, slider and select controls) on titled pages, built in one call with `tabula apply` and checked with `tabula outline` and `tabula check`, where page variables rerun or move the cards that depend on them, and the user's region comments reach you through `tabula watch`. Use when the user asks for a board, a canvas, a moodboard or a linked workspace of plots, tables and viewers, mentions tabula or board.json, or comments on a board.
---

# Building a tabula board

A board is a folder (`board.json`, one folder per page, one folder per card) served by `tabula serve` and opened on the
user's machine with `tabula open`. Everything you do goes through the `tabula` command while the server runs, so the
user sees each change at once. Every refusal is two lines on stderr, `tabula: what was wrong` and `Fix: the command`,
and exit 2. `tabula --help` lists every verb.

## Charts are chart cards, never Python plots

**Draw every chart as a chart card: the script prints the data, the browser draws it (MUI X Charts). Never draw a chart
with matplotlib, plotly, seaborn or any other Python plotting library.** Python plotting is slow: importing matplotlib
and saving a figure costs seconds on every run, and a card that reruns on each slider step stalls the board. A chart
card's script runs once, prints numbers, and its marker lines follow the slider in the browser with no rerun at all.
An image card is for pictures that are not charts (a rendered structure, a micrograph).

```python
import json, sys
request = json.load(sys.stdin)
print(json.dumps({"chart": {
    "kind": "line",                                        # line, scatter or bar
    "x": {"label": "NEB image", "data": list(range(21))},  # line and bar: x.data; scatter: each series' points
    "y": {"label": "E - E0 (eV)"},
    "series": [{"label": "CO2 hop", "data": energies}],    # data aligned with x.data; null for a gap
    "lines": [{"x": {"$var": "image"}}],                   # a reference line that follows the variable `image`
}}))
```

A scatter series is `{"label", "points": [{"x", "y"}, ...]}`. An axis takes `label`, `min`, `max` and `"log": true`. A
reference line is `{"x": number | {"$var": name}}` or `{"y": ...}`, with an optional `label`. A `$var` must be a variable
of the card's page; the server refuses the output otherwise, naming it.

## Workspaces and projects

Boards usually live in a workspace (a folder with `tabula.json`; boards under `boards/`, grouped into project folders).
One server serves it: the home page at `/`, each board at `/<token>/`. `tabula serve` and `tabula open` in a board's
folder find the workspace above it; `tabula open` opens that board, and `tabula open` at the workspace root opens
the home page. `tabula new --title T [--into PROJECT]` makes a board in the running workspace; `tabula project
create "<name>"`, `tabula board move --into <project> | --out`, `tabula board archive`, `tabula boards`. A page is
deleted with `tabula page rm <id>` (its folder goes to the board's `.tabula/trash/`). Never delete a board's folder;
archive it.

## A board in one call

Build or change a whole board with one plan file: pages, variables, stacks, cards and arrows. Cards that exist are
changed, new ones made; with `--prune` the cards a listed page holds but the plan does not go to the trash. Paths in the
plan (`script`, `html`, `file`, `source`) are relative to the plan file.

```json
{"pages": [{"id": "bands", "title": "Four bands",
  "variables": {"image": {"type": "number", "min": 0, "max": 20, "value": 0}},
  "stacks": {"left": {"gap": 24}},
  "cards": [
    {"id": "h1", "text": "## Barriers", "stack": "left", "x": 0, "y": 0, "w": 640},
    {"id": "energy", "title": "Energy along each band", "script": "energy.py", "depends": ["image"], "stack": "left"},
    {"id": "notes", "source": "notes.md", "stack": "left"},
    {"id": "viewer", "title": "Band viewer", "html": "viewer.html", "rightOf": "energy", "collapsed": true},
    {"id": "paper", "cite": "10.1126/sciadv.ade1473", "rightOf": "h1"},
    {"id": "next", "button": "Next: the MD runs", "link": "md", "below": "paper"}
  ],
  "arrows": [{"from": "energy", "to": "paper", "label": "compare"}]}]}
```

```bash
tabula apply plan.json             # prints what was made, changed, removed
tabula outline                     # one line per card: id, kind, box, stack, step, link, state
tabula check                       # overlaps, cut-off content, broken links, failed cards, missing files, unresolved citations; each with its fix; exit 1 if any
tabula shot --page bands [--card energy]   # a PNG of the page or one card, as the user sees it
```

Read `outline` and `check`, not `show`, unless you need the full JSON. Look at a `shot` before telling the user a board
is done.

## Placing cards

Never compute coordinates you do not need: `--below <card>`, `--right-of <card>` (`below`, `rightOf` in a plan), or
`--stack <name>` (the foot of that column) place a card; `--gap` sets the space (24). Without any, a card goes below
every card of the page. Width defaults to the anchor's (else 400). Height is never needed: every card takes the height
of its content (HTML, table, image, text, paper), and the cards below it move to keep their gaps. `--fixed` keeps a set
`--h` (charts, viewers that fill their frame); `tabula check` reports a fixed card whose content is cut off.

- Columns: `tabula stack set <name> a,b,c [--gap 24]` lines cards up in that order; `tabula stack rm <name>` frees them.
  `tabula arrange a,b,c,d,e --columns 2` deals cards into columns, each into the shortest (a masonry layout).
- Sections: `tabula section add <id> --title "..." --x --y --w --h` draws a titled region behind cards; moving it moves
  the cards inside.
- Arrows: `tabula arrow add <from> <to> [--title label]`, `tabula arrow rm <id>` (ids in `outline`).
- Steps: `--step N` on cards gives the page a reading order; the user walks it with the arrow keys.

## Card kinds

| Kind | Command | Shows |
|---|---|---|
| script | `card add <id> --script s.py` | its output: chart, table, image or HTML (below) |
| static page | `card add <id> --html page.html` | an HTML file, followed: the card reloads when the file changes |
| text | `text add <id> --text "<markdown>"` or `--file notes.md` | Markdown with citations (below); `--file` follows the file |
| embed | `embed add <id> --file x.pdf` or `--url <address>` | a PDF, image, video, YouTube video, or a link preview of any page |
| paper | `paper add <id> --cite <any citation form>` | the full reference, its DOI and the library PDF |
| button | `button add <id> --label "..." --link <target>` | one click goes to the target |
| control | `var add` / `control add` | a variable's slider or select |
| section | `section add <id> --title "..."` | a titled region behind cards |

On any card: `--link <target>` puts a link icon by the title (a target is `https://...`, `<page>`, `<page>/<card>`,
`<board token>`, `<board token>/<page>` or `<board token>/<page>/<card>`; `tabula boards` lists the tokens);
`--collapsed` (script cards, embeds, papers) shows the title alone and opens the content over the cards around it on a
click; `--title` takes `$math$`. `tabula card rm` moves a card to the trash; `tabula card restore <id>` or `tabula
trash` and `tabula trash restore <name>` bring it back. Prefer a static `--html` card or a text block over a script that
only prints a fixed page.

## Citations

Text blocks read citations in any form and resolve them (Citation.js, and the user's paperbank library when the
workspace names one): `[@doi:10.1126/sciadv.ade1473]`, `[@a; @b, p. 5]`, a bare DOI or doi.org address,
`arXiv:2401.12345`, `pmid:123`, `PMC123`, `isbn:...`, `[@pb:<paperbank id>]`, a key from the board's `references.bib`,
or `[@Evans2022]` when exactly one library paper matches. Each shows as "(Evans et al., 2022, p. 5)", opens its full
reference on a click and is listed at the end of the block. Cite by DOI when you can; `tabula check` names any citation
that does not resolve. `tabula refs [--format ris]` prints every citation of the board as BibTeX or RIS.

## A board command by command

```bash
tabula new boards/neb --title "NEB bands"            # then edit board.json: "python": "<interpreter>" if not python3
cd boards/neb && tabula serve --open                 # start the server, open the board in the user's browser
tabula page add bands --title "Four bands"
tabula var add image --number 0,20,1 --value 0       # the variable and its slider card
tabula card add energy --title "Energy along each band" --script energy.py --w 640
tabula text add note --text "Barrier from the CI-NEB image [@doi:10.1063/1.1329672]" --right-of energy --w 400
```

Positions and sizes are page units (pixels at 100%); the user can drag and resize any card. A variable's control is a
card like the others: `var add` puts one below the page's cards unless given a box or `--no-control`; `tabula control
add <id> --var <name>` places another.

## The card script

stdin is one JSON object: `{"variables", "page", "card", "out_dir", "board_dir"}`. `variables` holds only the variables
in the card's `--depends`. Write any file you show into `out_dir`; the last stdout line is the output:

| Output | Last line | Draw with it |
|---|---|---|
| chart | `{"chart": {...}}` | every plot |
| table | `{"table": {"columns": [...], "rows": [[...], ...]}}` | numbers to read |
| image | `{"image": "file.png"}` | pictures that are not charts |
| HTML | `{"html": "index.html"}` | a viewer or page of your own |

- `--depends a,b` reruns the script when a or b changes; keep such scripts fast (no plotting, read files once into a
  cache under `board_dir` if they are large). Outputs are cached by script and values, so a value seen before shows at
  once.
- `--bind a` posts `{"board": "variables", "values": {"a": ...}}` into an HTML card's frame on load and on every change,
  with no rerun; listen with `addEventListener("message", ...)`.
- A failing script keeps the last good output and shows its stderr on the card. Check with `tabula show`: each card's
  `state.error`, `state.running` and `state.seconds`.
- Each run is a fresh process with the board's Python (`"python"` in `board.json`, else `$TABULA_PYTHON`, else
  `python3`) in the card's folder, stopped after `--timeout` seconds (300).

## Changing a board

```bash
tabula var set image 12
tabula card set energy --script energy.py           # new script: reruns
tabula card set energy --x 0 --y 0 --w 800 --h 500  # move or resize
tabula text set note --text "..."
tabula card rm note                                 # any card; it goes to the trash (tabula card restore note)
tabula card run energy                              # rerun, ignoring the cache
tabula show                                         # the whole board as JSON (prefer tabula outline)
tabula search "barrier"                             # cards of every board by their words
```

## The user's comments

The user draws a box over cards, clicks one card (the comment is then about that card alone), or writes on the whole
page from the panel (its `region` is null and its screenshot shows every card of the page). Keep `tabula watch` running while you work on a board: it prints
one JSON line per comment or reply the user writes, with the page, the cards the box covers, the text and the path of a
screenshot of the box. Read the screenshot, do the work, then answer in the thread:

```bash
tabula watch                                        # blocks; --once returns after the first line
tabula comments --open                              # the Queue: comments waiting for an agent, in the user's order, top first
tabula comment reply <id> --text "Widened the table to 800 and sorted it by barrier"
tabula comment add --text "..." [--region X,Y,W,H]    # your own comment; no region means the whole page
```

Work the Queue top first: the user orders it by dragging on the Board tab. Only the user resolves a comment; your reply
marks it answered. A held comment is parked by the user: leave it until it is back in the Queue (a reply to it is
refused).

## In the browser

The user selects and drags (V), pans (H, two-finger scroll over anything, cards included), zooms (pinch, Cmd/Ctrl +/-,
Shift 1 to fit), clicks into a card to scroll inside it, writes text blocks (T, double-click to edit), comments (C),
deletes (Delete) and undoes (Cmd/Ctrl+Z), searches (Cmd/Ctrl+K), drops or pastes files, addresses, DOIs and words onto
the board, follows links and buttons (Back returns), and stacks, arranges, connects or copies the link of selected cards. The left panel lists the pages and the current
page's variables; the right panel holds the page's comments and the Board (Queue, Answered, Held, Done).

## The read-only address

`tabula link` prints a board's read-only address, after cavitas's: `/<secret>/<token>/`, one secret per server start.
It shows the board and changes nothing: the server answers only GET there, and the page offers only Select, Hand and
zoom (no text, comments, delete, page edits; controls show their values and do not move). Inside an ssh session it is
also served on the address the ssh came in on, so it can be clicked as it stands; the address is the secret. The
`ssh -L` line it prints is the fallback. `tabula open --read-only` opens it on the user's device through VS Code. It
stops working when the server restarts; run `tabula link` again for the new one.
