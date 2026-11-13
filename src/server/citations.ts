/**
 * Citations resolved to full references with Citation.js (DOI content negotiation, PubMed, ISBN, Wikidata, BibTeX), and
 * matched to a paperbank library when the workspace names one (`"paperbank": {"command", "library"}` in tabula.json, or
 * TABULA_PAPERBANK_COMMAND and TABULA_PAPERBANK_LIBRARY), so a cited paper's PDF opens from the board. Resolved
 * records are kept in `<workspace>/.tabula/citations.json`, so a key is looked up once.
 */
import { Cite, plugins } from "@citation-js/core";
import "@citation-js/plugin-bibtex";
import "@citation-js/plugin-csl";
import "@citation-js/plugin-doi";
import "@citation-js/plugin-isbn";
import "@citation-js/plugin-pubmed";
import "@citation-js/plugin-ris";
import "@citation-js/plugin-wikidata";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { canonicalKey } from "../core/board.js";
import { writeAtomic } from "./store.js";

(plugins.config.get("@isbn") as { api: string[] }).api = ["googlebooks", "openlibrary"];

const run = promisify(execFile);
const RETRY_MS = 10 * 60_000;

type Csl = Record<string, unknown> & { id?: string; DOI?: string; URL?: string; title?: string };

export interface Resolved {
  key: string;
  ok: boolean;
  /** In-text form, e.g. "Evans et al., 2022". */
  short?: string;
  /** The full reference as HTML (APA). */
  reference?: string;
  title?: string;
  doi?: string;
  url?: string;
  /** Where the board serves the paper's PDF, when the library holds it. */
  pdf?: string;
  error?: string;
}

interface Paperbank {
  command: string;
  library: string;
}

interface Kept {
  csl: Csl;
  paper?: string;
}

export class Citations {
  private kept: Record<string, Kept>;
  private failed = new Map<string, { at: number; error: string }>();
  private pending = new Map<string, Promise<Kept>>();
  private readonly file: string;
  readonly paperbank: Paperbank | null;

  constructor(root: string, config: { paperbank?: Partial<Paperbank> } = {}) {
    this.file = join(root, ".tabula", "citations.json");
    this.kept = existsSync(this.file) ? (JSON.parse(readFileSync(this.file, "utf8")) as Record<string, Kept>) : {};
    const command = config.paperbank?.command ?? process.env.TABULA_PAPERBANK_COMMAND;
    const library = config.paperbank?.library ?? process.env.TABULA_PAPERBANK_LIBRARY;
    this.paperbank = command && library ? { command, library } : null;
  }

  /** Where a library paper's PDF is on disk, or null. */
  pdfPath(paper: string): string | null {
    if (!this.paperbank || !/^[0-9a-f]{64}$/.test(paper)) return null;
    const path = join(this.paperbank.library, paper.slice(0, 2), paper, "paper.pdf");
    return existsSync(path) && statSync(path).isFile() ? path : null;
  }

  async resolve(keys: string[], bibFiles: string[]): Promise<Record<string, Resolved>> {
    const answers: Record<string, Resolved> = {};
    await Promise.all(
      keys.map(async (raw) => {
        const key = canonicalKey(raw);
        try {
          answers[raw] = this.describe(key, await this.record(key, bibFiles));
        } catch (error) {
          answers[raw] = { key, ok: false, error: (error as Error).message };
        }
      }),
    );
    return answers;
  }

  /** Every resolved record of these keys as BibTeX or RIS, for a reference manager. */
  async export(keys: string[], bibFiles: string[], format: "bibtex" | "ris"): Promise<string> {
    const records: Csl[] = [];
    for (const key of keys) {
      try {
        records.push((await this.record(canonicalKey(key), bibFiles)).csl);
      } catch {
        continue;
      }
    }
    return new Cite(records).format(format === "bibtex" ? "bibtex" : "ris", { format: "text" }) as string;
  }

  private describe(key: string, kept: Kept): Resolved {
    const csl = { ...kept.csl };
    for (const field of ["title", "container-title"])
      if (typeof csl[field] === "string") csl[field] = (csl[field] as string).replace(/[\s\u00a0]+/g, " ").replace(/ (<\/?su[bp]>)/g, "$1").trim();
    const cite = new Cite(csl);
    const short = String(cite.format("citation", { template: "apa", format: "text" } as never)).replace(/^\(|\)$/g, "");
    const reference = String(cite.format("bibliography", { template: "apa", format: "html" }));
    const doi = typeof kept.csl.DOI === "string" ? kept.csl.DOI : undefined;
    return {
      key,
      ok: true,
      short,
      reference,
      title: typeof csl.title === "string" ? csl.title : undefined,
      doi,
      url: doi ? `https://doi.org/${doi}` : typeof kept.csl.URL === "string" ? kept.csl.URL : undefined,
      pdf: kept.paper && this.pdfPath(kept.paper) ? `/api/papers/${kept.paper}/paper.pdf` : undefined,
    };
  }

  private async record(key: string, bibFiles: string[]): Promise<Kept> {
    const local = this.fromBib(key, bibFiles);
    if (local) return local;
    if (this.kept[key]) return this.kept[key]!;
    const failed = this.failed.get(key);
    if (failed && Date.now() - failed.at < RETRY_MS) throw new Error(failed.error);
    if (!this.pending.has(key))
      this.pending.set(
        key,
        this.lookUp(key)
          .then((kept) => {
            this.kept[key] = kept;
            mkdirSync(join(this.file, ".."), { recursive: true });
            writeAtomic(this.file, `${JSON.stringify(this.kept, null, 1)}\n`);
            return kept;
          })
          .catch((error: Error) => {
            this.failed.set(key, { at: Date.now(), error: error.message });
            throw error;
          })
          .finally(() => this.pending.delete(key)),
      );
    return this.pending.get(key)!;
  }

  private fromBib(key: string, bibFiles: string[]): Kept | null {
    for (const file of bibFiles) {
      if (!existsSync(file)) continue;
      const entries = plugins.input.chain(readFileSync(file, "utf8")) as Csl[];
      const entry = entries.find((e) => e.id === key);
      if (entry) return { csl: entry };
    }
    return null;
  }

  private async lookUp(key: string): Promise<Kept> {
    if (key.startsWith("pb:")) return this.fromLibrary({ id: key.slice(3) });
    const doi = key.startsWith("doi:") ? key.slice(4) : key.startsWith("arxiv:") ? `10.48550/arxiv.${key.slice(6)}` : null;
    if (doi) {
      const paper = await this.libraryId({ doi }).catch(() => null);
      if (paper) return this.fromLibrary({ id: paper });
      return { csl: await this.online(doi) };
    }
    if (key.startsWith("pmid:") || key.startsWith("PMC") || key.startsWith("isbn:") || key.startsWith("wikidata:"))
      return { csl: await this.online(key.startsWith("isbn:") ? key.slice(5) : key.startsWith("wikidata:") ? key.slice(9) : key) };
    const authorYear = /^([A-Za-zÀ-ɏ'-]+?)(\d{4})[a-z]?$/.exec(key);
    if (authorYear) return this.fromLibrary({ author: authorYear[1]!, year: Number(authorYear[2]) });
    throw new Error(`${key} is no DOI, arXiv, PubMed, ISBN, Wikidata or paperbank id, and no references.bib entry`);
  }

  private async online(input: string): Promise<Csl> {
    const records = (await plugins.input.chainAsync(input)) as Csl[];
    if (!records.length) throw new Error(`nothing found for ${input}`);
    return records[0]!;
  }

  private async paperbankCall(args: string[]): Promise<Record<string, any>> {
    if (!this.paperbank) throw new Error("no paperbank is configured");
    const { stdout } = await run(this.paperbank.command, args, { timeout: 30_000, maxBuffer: 32 << 20 });
    const answer = JSON.parse(stdout) as { ok: boolean; data: Record<string, any>; error?: { fix?: string } };
    if (!answer.ok) throw new Error(`paperbank ${args[0]}: ${JSON.stringify(answer.error)}`);
    return answer.data;
  }

  /** The id of the one library paper matching the query, or null; two or more matches are refused, never guessed. */
  private async libraryId(query: Record<string, unknown>): Promise<string | null> {
    const data = await this.paperbankCall(["filter", "--query", JSON.stringify({ ...query, kind: "paper" }), "--json", "id", "--limit", "3"]);
    const papers = data.papers as { id: string }[];
    if (papers.length > 1) throw new Error(`${papers.length} library papers match ${JSON.stringify(query)}; cite one by its DOI or pb:<id>`);
    return papers[0]?.id ?? null;
  }

  private async fromLibrary(query: { id?: string; author?: string; year?: number }): Promise<Kept> {
    const id = query.id ?? (await this.libraryId(query));
    if (!id) throw new Error(`no library paper matches ${JSON.stringify(query)}`);
    const data = await this.paperbankCall(["show", id, "--json", "record"]);
    const record = data.record as { id: string; csl: Csl };
    return { csl: { ...record.csl, id: record.id }, paper: record.id };
  }
}
