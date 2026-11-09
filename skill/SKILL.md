---
name: tabula
description: Build and drive a tabula board: a tldraw canvas of live cards (charts, tables, images, HTML, text blocks, slider and select controls) on titled pages, where page variables rerun or move the cards that depend on them, and the user's region comments reach you through `tabula watch`. Use when the user asks for a board, a canvas, a moodboard or a linked workspace of plots, tables and viewers, mentions tabula or board.json, or comments on a board.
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

## A board in six commands

```bash
tabula new boards/neb --title "NEB bands"            # then edit board.json: "python": "<interpreter>" if not python3
cd boards/neb && tabula serve --open                 # start the server, open the board in the user's browser
tabula page add bands --title "Four bands"
tabula var add image --number 0,20,1 --value 0 --x 0 --y 420 --w 520 --h 64   # the variable and its slider card
tabula card add energy --title "Energy along each band" --script energy.py --x 0 --y 0 --w 640 --h 400
tabula text add note --text "Barrier from the CI-NEB image" --x 680 --y 0 --w 400 --h 80
```

Positions and sizes are page units (pixels at 100%); every card, control and text block is placed by its `--x --y --w
--h`, and the user can drag and resize any of them. A variable's control is a card like the others: `var add` puts one
below the page's cards unless given a box or `--no-control`; `tabula control add <id> --var <name> --x .. --y .. --w ..
--h ..` places another.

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
tabula card rm note                                 # cards, text blocks and controls alike
tabula card run energy                              # rerun, ignoring the cache
tabula show                                         # the whole board as JSON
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

The user selects and drags (V), pans (H, two-finger scroll), zooms (pinch, Cmd/Ctrl +/-, Shift 1 to fit), writes text
blocks (T, double-click to edit), comments (C) and deletes (Delete). The left panel lists the pages and the current
page's variables; the right panel holds the page's comments and the Board (Queue, Answered, Held, Done).

## The read-only address

`tabula link` prints a board's read-only address, after cavitas's: `/<secret>/<token>/`, one secret per server start.
It shows the board and changes nothing: the server answers only GET there, and the page offers only Select, Hand and
zoom (no text, comments, delete, page edits; controls show their values and do not move). Inside an ssh session it is
also served on the address the ssh came in on, so it can be clicked as it stands; the address is the secret. The
`ssh -L` line it prints is the fallback. `tabula open --read-only` opens it on the user's device through VS Code. It
stops working when the server restarts; run `tabula link` again for the new one.
