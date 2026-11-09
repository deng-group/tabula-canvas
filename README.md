# tabula

A canvas of live cards for research. A board has pages; each page has a title, variables (sliders and choices) and cards. A card is a script whose output (an image, a table or an HTML page) is shown on the canvas, or a text block. When a variable changes, the cards that depend on it run again; HTML cards that bind it get the new value at once, without a rerun. Comments are drawn as boxes over the cards and answered by agents from the command line.

The canvas is [tldraw](https://tldraw.dev) (its licence shows a watermark without a key). The comment model, the cache and the VS Code open path are taken from folio.

## Install

```bash
cd ~/tabula && bun install && (cd web && bun install && bunx vite build)
ln -s ~/tabula/bin/tabula ~/.local/bin/tabula
```

`bin/tabula` runs `src/cli/main.ts` with bun. Comment screenshots use Playwright's Chromium (`bunx playwright install chromium`); without it a comment is kept without one.

## Use

```bash
tabula new boards/neb --title "NEB bands"
cd boards/neb && tabula serve --open                  # start the server, open it in your browser through VS Code
tabula page add bands --title "Four bands"
tabula var add image --number 0,20,1 --value 0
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
| An image (png, svg, jpg) | `{"image": "plot.png"}` |
| An HTML page | `{"html": "index.html"}` |
| A table | `{"table": {"columns": ["band", "barrier_eV"], "rows": [["CO2", 0.41]]}}` |

Each run is a new process with the board's Python (`"python"` in `board.json`, else `$TABULA_PYTHON`, else `python3`), with the card's folder as the working directory, stopped after the card's `timeout` (300 s by default). Outputs are cached by the card, its script bytes and the values it depends on, so returning to a value already seen shows the result at once. A failed run keeps the last good output and shows the error on the card.

An HTML card with `bind` receives every change of the bound variables as a message, and once on load:

```js
addEventListener("message", (event) => {
  if (event.data?.board === "variables") show(event.data.values.image);
});
```

## The board on disk

```
board.json                          {"title", "pages": [page ids], "python"?}
pages/<page>/page.json              {"title", "variables": {name: {"type": "number", "min", "max", "step", "value"} | {"type": "choice", "options", "value"}}}
pages/<page>/cards/<card>/card.json {"title", "x", "y", "w", "h", "script", "depends", "bind", "timeout", "text"?}
pages/<page>/cards/<card>/card.py   the script (none for a text block)
.tabula/                            server record and log, output cache, comments with their screenshots
```

One file per card, so two agents editing two cards never write the same file. The server validates every file at start and refuses a board whose cards name undeclared variables.

## In the browser

| Do | How |
|---|---|
| Select, move, resize | Select tool (V); drag a card by its title bar |
| Pan | Hand tool (H), two-finger scroll, or space-drag |
| Zoom | pinch, Cmd/Ctrl + or −, Cmd/Ctrl 0 for 100%, Shift 1 to fit the cards |
| Write | Text tool (T) and click; double-click a text block to edit it, Esc or a click elsewhere to finish |
| Delete | select cards, then Delete or Backspace |
| Comment | Comment tool (C), drag a box, type, Enter |
| Pages | the tabs at the top; double-click to rename, + to add |

## Check

`bun test/e2e.ts` (set `TABULA_PYTHON` to any Python 3) builds a board in a temporary folder through the CLI, drives it in headless Chromium and prints one line per check: rendering, reruns, binding, dragging, zoom, pinch, trackpad pan, text blocks, delete, comments with screenshots, `watch`, reload, stop.
