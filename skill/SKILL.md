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

**Draw every chart as a chart card: the script prints the data, the browser draws it (Observable Plot, SVG). Never draw a chart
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

A scatter series is `{"label", "points": [{"x", "y"}, ...]}`; a point may carry `"ey"` for an error bar. Each series may set
its own `"kind"` (`line`, `scatter`, `bar`), so scatter points, a fitted line and bars share one pair of axes; a line
series takes `data` aligned with `x.data`, or `points`. A line series with `"lo"` and `"hi"` (aligned with `data`) gets a
shaded band. Per series: `color`, `size` (marker radius in px, default 2), `width` (line width in px, default 1.25),
`"dash": true`, `"marker": true | false` (line markers; default on up to 60 points), `opacity`.

An axis takes `label`, `min`, `max` and `"log": true`. Axis labels and series labels render `$...$` as LaTeX
(`"$E_\\mathrm{DFT}$ (eV atom$^{-1}$)"`). A reference line is `{"x": number | {"$var": name}}`, `{"y": ...}`, or a
sloped line `{"slope": 1, "intercept": 0}` across the whole frame (the parity diagonal), each with optional `label`,
`"dash": true` and `color`. A `$var` must be a variable of the card's page; the server refuses the output otherwise,
naming it.

Chart options: `"equal": true` gives both axes the same range and a square frame (parity plots); `"legend"`:
`bottom` (default when there are two or more series), `top` or `none`; `"font"`: text size in px (default 11);
`"grid": true` adds grid lines (off by default).

```python
print(json.dumps({"chart": {
    "kind": "scatter", "equal": True,
    "x": {"label": "$E_\\mathrm{DFT}$ (eV atom$^{-1}$)"}, "y": {"label": "$E_\\mathrm{MACE}$ (eV atom$^{-1}$)"},
    "series": [{"label": "train", "points": train, "size": 1.5, "opacity": 0.5}, {"label": "test", "points": test, "size": 1.5}],
    "lines": [{"slope": 1}],
}}))
```

## Structures: one cavitas panel per card, never a Split

**Show each structure as its own card: a script card that exports one `cavitas.View(...)` and prints `{"html": "view.html"}`. Never put a `cavitas.Split(...)` on a board** (user, 2026-11-23). A Split locks its panes inside one card, so they cannot be moved, resized, commented on or set beside their own chart, and a page cannot spread a large set of structures out as a mood board does.

Panels that are compared still move together, as a Split's panes do: rotation, pan, zoom and play are bonded across the cards, and one control card on the page drives them. cavitas does not link separate cards yet (the link and the control card are wanted cavitas features). Until it does, give compared panels the same `camera_view` and `camera_projection` so they start from the same view.

```python
view = cavitas.View(atoms, title="Zr centred, current", camera_view="x", camera_projection="orthographic", height=520)
view.export(Path(request["out_dir"]) / "view.html")
print(json.dumps({"html": "view.html"}))
```

Every cavitas viewer on a board follows three defaults (user, 2026-11-24):

- **It carries the energy of every frame in its properties.** Pass `properties={"energy": [...]}` (one value per frame, eV) unless the frames already carry it (an ASE calculator, `info["energy"]`, a pymatgen `Vasprun`); a viewer whose Properties panel says "These frames carry no energy" is not done.
- **The settings panel starts closed:** `panel_open=False`.
- **Buttons hidden until the pointer is over the viewer:** `chrome_on_hover=True` (keep `show_chrome` on). The buttons fade in on hover and out when the pointer leaves, so play, frame steps and the panel toggle stay reachable; `show_chrome=False` removes them for good and is not used.

```python
view = cavitas.View(trajectory, properties={"energy": energies}, panel_open=False, chrome_on_hover=True, camera_view="x", camera_projection="orthographic", height=560)
```

## The paper look

`tabula board set --look paper` draws cards as figures in a paper: no border, background or title bar, a white page,
the title as a caption above the content. `tabula board set --figure-numbers` captions every figure card (charts,
images, viewers, tables, embeds) "Fig. 1.", "Fig. 2." across the board, in page order and top to bottom; text cards,
buttons and controls are not numbered. Science boards use both. Make an HTML card's own background transparent or
white so it merges with the page.

## Dense pages: the user reads at 120% zoom

The user reads a board at 120% browser zoom (user, 2026-11-26: "at 120% zoom I get the best font size reading but I am barely having any info"), so a page must carry its information in little space while its text stays at full size. These rules come from the redesign of the VASP page of the board "Global minimum of the collaboration hosts":

- **Small cards, full-size text.** Size cards for content, not for air: when a page feels empty at 120%, cut every card to half its width and height (or less) and scale the positions by the same factor, so the layout stays and the text keeps its size. A structure viewer can go to 150 x 150 and an MD viewer to 320 x 310.
- **A section fills one screen at 120%**, about 1184 x 656 page units on a 1440 x 810 screen: a grid of charts sized so the whole section is seen at once with nothing else needed (user, 2026-11-26, on the PXRD grid: "see how this one can be improved with display in full screen at 120%").
- **One gap, 8.** Cards sit 8 apart, and a card inside a section sits 8 from the section's edge, below a 24-high section title. Card captions, section titles and text cards then share the same left edge; nothing is indented on its own.
- **Square, thin, the same border everywhere.** Cards, sections, code blocks, controls and buttons all have a 2 px corner and the same thin line (tabula's default since 2026-11-26: `--radius-card: 2px`, caption strip 20 px, section title 13 px with 4/8 padding, chart padding 2 px, table cells 3/6 px, no padding on paper text cards). Never bring back rounded pills or 16 px corners.
- **No legend under each chart of a grid.** A grid of charts that share series gets one key line above the grid (which colour is what, and any offset each curve is raised by), the chart's own differences go into its caption, and every chart sets `"legend": "none"`. Axis labels are short and in LaTeX (`$2\\theta$ ($^\\circ$)`, "Normalised intensity"), so the plot takes most of the card.
- **A script that draws its own SVG draws it at the card's size.** An HTML chart with a fixed viewBox scales its text down with the card (a 540-wide viewBox in a 276-wide card gives 5 px text): set the viewBox to the card's width and height and keep the text at 11 px, leaving room for labels at the right edge. A cavitas view's `height` is the card height minus the 20 px caption.
- **Headings inside sections are bold paragraphs** (`**Zr**`, 20 high), not `###`, which needs 30 px and is clipped in a dense row.
- **Text that will not fit at half size scrolls inside its card** (`--fixed` at the halved height) rather than growing past its neighbours; say which cards scroll.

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
tabula apply plan.json             # prints what was made, changed, removed; pages are made first and take the plan's order
tabula settle                      # load every page headless so each card takes the height of its content
tabula outline                     # one line per card: id, kind, box, stack, step, link, state
tabula check                       # overlaps, cut-off content, the page past the screen, cards across a section, near-miss edges, uneven gaps, off-grid boxes, non-standard spans, broken links, failed or stale cards, unresolved values, missing files, citations; each with its fix; exit 1 if any (the user's own overlaps are listed apart and do not count)
tabula space --at <card> --right N | --down N   # make room (below)
tabula trace                       # each script card's script and inputs with their sha256, and the inputs changed since it ran
tabula shot --page bands [--card energy]   # a PNG of the page or one card, as the user sees it
```

The plan is the board's single source: change the plan and re-apply it, so a re-apply never brings back what was
removed by hand. After an apply with no browser open, run `tabula settle` before `tabula check`: text heights are only
measured when a browser loads a page. Read `outline` and `check`, not `show`, unless you need the full JSON. Look at a
`shot` of every page before telling the user a board is done. `tabula page move <id> --before <id> | --last` reorders
pages. A page must fit one screen: `"screen": {"w": 1440, "h": 810}` in `board.json` is the default `check` uses.

## Placing cards: the page grid

Every board has a page grid (`"grid"` in `board.json`; `tabula migrate-grid` puts an older board on it): 12 columns of
96 with 24 gutters and 12 margins tile the 1440-wide screen, and every y and height is a multiple of the 8-unit row.
Column k (0-based) starts at x = 12 + 120 k; the columns repeat past the screen at the same pitch.

| Span | Width | Use |
|---|---|---|
| 3 | 336 | a small chart, a term card, a narrow text block |
| 4 | 456 | a cavitas panel (4 columns × at least 456 high), a standard chart |
| 6 | 696 | a wide chart, a two-panel comparison |
| 8 | 936 | a page headline, a long text block (keep its text at 560 or less) |
| 12 | 1416 | a full-width section |

- Your boxes snap to the grid: x to the nearest column line, y and h to the row, w to the nearest standard span. Give
  spans and columns, not pixels you then hope survive.
- You may not overlap a card. `card add`, `card set`, `apply` and `var add` refuse a box that would, naming the cards in
  the way, the nearest free cell of the same size, and the `tabula space` command that makes room. A plan is checked as a
  whole before anything is written, so it may pass through an overlap on its way to a clean end.
- Make room with `tabula space --at <card> --right N` (every card and section right of that card whose rows meet its
  rows moves N columns right) or `--down N` (every card below it whose columns meet its columns moves N rows down);
  `--at col:N` or `--at row:N` moves everything past that line. A moved section takes its cards. Nothing else moves,
  and the user can undo it in the browser.
- The user's drags and resizes snap to the grid and may overlap: such a card is marked `"placed": "user"`, `outline`
  says `user-placed`, and `check` lists its overlaps apart. Leave those cards where the user put them.
- Reflow stays inside its container. A card takes the height of its content, but a card that grows pushes only the cards
  of its own section (the section grows into free space below it) or its stack, never a neighbour that merely shares its
  width. With no room below, it keeps its height, scrolls inside its cells, and `check` reports it `cut-off` with the
  `tabula space --at <card> --down N` that frees it; it grows as soon as the room is there. So put a column of cards
  whose heights come from their content in a stack, and leave room under a card that will grow.
- `--below <card>`, `--right-of <card>` (`below`, `rightOf` in a plan) or `--stack <name>` (the foot of that column)
  still place a card one gutter away; without any, a card goes below every card of the page. `--fixed` keeps a set `--h`
  (charts, viewers that fill their frame).
- Keep every position in the board's one plan file, and change the layout by changing the plan and re-applying it.

Sources: Material Design's 12-column grid and 8 dp baseline (https://m2.material.io/design/layout/responsive-layout-grid.html),
Tableau's tiled and floating items (https://help.tableau.com/current/pro/desktop/en-us/dashboards_organize_floatingandtiled.htm),
Grafana's `gridPos` (https://grafana.com/docs/grafana/latest/visualizations/dashboards/build-dashboards/view-dashboard-json-model/),
react-grid-layout's collision rules (https://github.com/react-grid-layout/react-grid-layout), the Nature figure guide
(https://research-figure-guide.nature.com/figures/building-and-exporting-figure-panels/).

- Columns: `tabula stack set <name> a,b,c [--gap 24]` lines cards up in that order; `tabula stack rm <name>` frees them.
  `tabula arrange a,b,c,d,e --columns 2` deals cards into columns, each into the shortest (a masonry layout).
- Sections: `tabula section add <id> --title "..." --x --y --w --h` draws a titled region behind cards; moving it (by a
  drag, `section set --x --y` or `space`) moves the cards inside, and a card that grows inside it moves only its cards.
  `check` reports a card that lies partly inside a section (`crosses-section`).
- Arrows: `tabula arrow add <from> <to> [--title label]`, `tabula arrow rm <id>` (ids in `outline`).
- Threads: `tabula thread add <id> --title T [--after THREAD | --first] [--page P]` makes a column (a topic or subtopic) with its title as a header; `thread set <id> --title T`, `thread rm <id>` (its items go to the thread before it), `thread move <id> --after THREAD | --first`. Along y a thread holds an ordered list of items: a group, or a card in no group (a group of one); put one there with `tabula group add ... --thread T [--after ITEM]`, `group move <id> --thread T [--after ITEM]` or `card set <id> --thread T [--after ITEM]`. The server places everything (x from the thread order and each thread's widest item; y from the item order; a group's frame fits around its cards, which keep their places relative to each other): a card that grows pushes only its group, only the items below it in the same thread move, and a thread that widens moves the threads to its right. A card in a thread refuses `--x`/`--y`. A page without threads keeps free placement; on a threaded page every card in no group is adopted into the last thread. A plan takes `"threads": [{"id": "t1", "title": "...", "groups": ["g1", "card-id"]}]` per page, in order, and `--prune` removes the threads the plan no longer lists. `outline` shows thread > group > card; `check` reports no overlap between items laid out by threads. Browser: drag a group (the items around it slide aside live) or a thread header; Alt+Left/Right moves the selected group between threads, Alt+Up/Down within its thread. Use threads to keep a large board tidy: one thread per topic, one group per figure-with-its-note. References: Figma auto layout (https://help.figma.com/hc/en-us/articles/360040451373), react-grid-layout (https://github.com/react-grid-layout/react-grid-layout).
- Stacks keep their stored order (`stack set`, `arrange` and a drag within the column write it), so moving the head card moves the column and never puts a member above its heading. `tabula settle` measures every card, also those far outside the viewport.
- Groups: `tabula group add <id> <a,b,c> [--title T]` makes cards select and move together, as grouped objects in a slide
  editor (a card is in at most one group; a group holds two or more cards; removing a card takes it out of its group).
  `tabula group rm <id>` ungroups (the cards stay); `tabula group move <id> --x X --y Y` moves every member by the same
  offset so the group's top-left lands there. `outline` shows each card's group; a plan lists
  `"groups": [{"id": "pair", "cards": ["a", "b"], "title": "..."}]` per page, and `--prune` dissolves the groups the plan
  no longer lists.
- Steps: `--step N` on cards gives the page a reading order; the user walks it with the arrow keys.

## Card kinds

| Kind | Command | Shows |
|---|---|---|
| script | `card add <id> --script s.py` | its output: chart, table, image or HTML (below) |
| static page | `card add <id> --html page.html` | an HTML file, followed: the card reloads when the file changes |
| text | `text add <id> --text "<markdown>"` or `--file notes.md` | Markdown with citations (below); `--file` follows the file |
| code | `code add <id> --file script.py` or `--text "<code>" --lang python` | the code highlighted under its file's name (highlight.js); `--file` follows the file; the language comes from the extension or `--lang` |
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

Two optional keys go beside the output on the same line:

- `"inputs": ["/abs/path/data.csv", ...]`: the files the script read. The runner keeps the sha256 of the script and of
  each input, `tabula trace` lists them, and `tabula check` names a card whose input changed after it ran (`stale`).
  List every file a number on the card comes from: a board must be traceable to stored scripts and hashed inputs.
- `"values": {"zr_gain": 217, "unit": "meV/fu"}`: numbers and words that text cards and titles of the same page show
  as `{{card.zr_gain}}` (`{{page/card.zr_gain}}` for a card of another page). Never type a computed number into a text card; print it as a value and reference it, so the
  text follows the data. `tabula check` names a reference that does not resolve (`unresolved`).

- `--depends a,b` reruns the script when a or b changes; keep such scripts fast (no plotting, read files once into a
  cache under `board_dir` if they are large). Outputs are cached by script and values, so a value seen before shows at
  once.
- `--bind a` posts `{"board": "variables", "values": {"a": ...}}` into an HTML card's frame on load and on every change,
  with no rerun; listen with `addEventListener("message", ...)`.
- An HTML card is a live iframe only while it is on screen, big enough and touched (pointer over it, or clicked into), and stays live untouched while at least half of it is in view and fills a tenth of the screen; otherwise a picture of its last live view (its WebGL canvases copied, every second while live) or the server's poster PNG of it shows (`.tabula/cache/<key>/poster-<w>x<h>.png`, rendered in headless Chromium whenever the output or the card's size changes). Many viewer cards on one page therefore do not run into the browser's limit of about 16 live WebGL contexts. To let a card keep its last view, answer the message `{"board": "snapshot"}` with `parent.postMessage({board: "snapshot", png: canvas.toDataURL()}, "*")` (use `preserveDrawingBuffer`); it is shown as the poster until the output changes. Post `{board: "snapshots"}` to the parent once ready to say the page answers, and its canvases are no longer copied every second (cavitas exports do both). `settle` and `shot` keep frames live.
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
the board, follows links and buttons (Back returns), and stacks, arranges, connects or copies the link of selected cards. Select two or more cards and press Ctrl/Cmd+G (or the Group button in the selection bar) to group them, Ctrl/Cmd+Shift+G (or Ungroup) to take a group apart; a click on any member selects the whole group, a drag moves all members, a double-click on a member enters the group and selects that member alone (Escape leaves it); undo and redo cover grouping. Double-click the board title in the left panel (or its pencil) to rename the board, double-click a page row (or its pencil, or F2 for the current page) to rename a page; Enter or leaving the field saves, Escape cancels, an empty name is refused by the server.
The left panel lists the pages only (no variables), each page row's Copy page reference (copy icon, on hover or focus) puts one short line on the clipboard to paste into a prompt: `tabula page <board id>/<page id>: "<page title>" on the board "<board title>" (board id ..., page id ...). Read it: tabula outline --page <page id>`, the House button at its top returns to the workspace home and the Copy board id button beside it puts the board token on the clipboard; the board title stays on one line, cut with an ellipsis when the rail is narrow, and the page list has no "Pages" heading; the right panel holds the page's comments and the Board (Queue, Answered, Held, Done), with a Copy page reference button beside its toggle for the current page, shown open or shut, and a Read only switch (lock icon, remembered per board in that browser; shown only while the panel is open) that locks the canvas and the page list and hides the tool row. Each panel's toggle stays in its window corner, open or shut.

## The read-only address

`tabula link` prints a board's read-only address, after cavitas's: `/<secret>/<token>/`, one secret per server start.
It shows the board and changes nothing: the server answers only GET there, and the page offers only Select, Hand and
zoom (no text, comments, delete, page edits; controls show their values and do not move). Inside an ssh session it is
also served on the address the ssh came in on, so it can be clicked as it stands; the address is the secret. The
`ssh -L` line it prints is the fallback. `tabula open --read-only` opens it on the user's device through VS Code. It
stops working when the server restarts; run `tabula link` again for the new one.

## Building a science board with the user

A science board discusses one question the way a mood board does: pictures and charts first, each with a short claim,
spread over one-screen pages the user walks with the buttons. These rules come from the user's own boards:

- Every page opens with a claim headline (what the page shows, stated as a fact), at 12,0, 8 columns (936) wide, and a
  black `Next: ...` button card at 972,0, 4 columns (456) wide, linking to the next page. The user prefers the button to
  a text link.
- The page grid on every page: three columns of span 4 (x 12, 492, 972, 456 wide) or two of span 6 (x 12, 732); content
  starts at y 64. Text cards are at most 560 wide (65-75 characters a line). A page stays inside 1440 x 810; more content
  is another page.
- Cards that sit side by side are one gutter apart: 24 on the page grid, 8 on a dense page (see Dense pages); `check` reports the 24 gutter, so its gap lines are expected on a dense page.
- The first page holds the question (one sentence, one unknown), the structures it is about, the premise and the answer
  found, and a term card for each key term (what it means in plain words, its numbers).
- Published measurements, published calculations, our results and our estimates are separate blocks; an estimate never
  sits under a heading of known facts.
- A method page shows the steps as text cards in columns, numbered 1, 2, 3 in the text, grouped under what each group
  does. A flowchart (Mermaid in an HTML card, `flowchart TD`, transparent background) earns its place only when it shows
  what the cards cannot, such as a branch. Mermaid 11 reads a label starting "1. " as a Markdown list ("Unsupported
  markdown: list"): write "1 · ...".
- No big tables: a table that repeats a chart's numbers is removed. One chart per comparison, on a common zero.
- Structures are cavitas viewers, one per card, never a Split (see above), looking along the axis that shows the change.
- The last page lists what is still open, and a sources page lists every card's script and inputs with their hashes.
- Every number in a text card comes from a card's `"values"`; every script lists its `"inputs"`.
- Keep the plan file and the card scripts in the experiment folder (`experiments/NN_topic/board-src/`), not in the board
  folder, so they sit beside the data they read.
- One writer per board: before changing a board another session is working on, agree who writes, and say when you are
  done.
- When the user comments, work the Queue top first, change the plan, re-apply, settle, check and look at the shot, then
  reply in the thread with what changed.
