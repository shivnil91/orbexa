import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { clone, decodePaymentsState, encodePaymentsState } from "./codec.ts";
import { emptyPaymentsState, type PaymentsState } from "./types.ts";

export interface PaymentsStore {
  read(): Promise<PaymentsState>;
  update<T>(mutate: (state: PaymentsState) => Promise<T> | T): Promise<T>;
}

export class MemoryPaymentsStore implements PaymentsStore {
  private state: PaymentsState;

  constructor(initial?: PaymentsState) {
    this.state = clone(initial ?? emptyPaymentsState());
  }

  async read(): Promise<PaymentsState> {
    return clone(this.state);
  }

  async update<T>(mutate: (state: PaymentsState) => Promise<T> | T): Promise<T> {
    const draft = clone(this.state);
    const result = await mutate(draft);
    this.state = draft;
    return clone(result);
  }
}

const chains = new Map<string, Promise<unknown>>();

function withFileLock<T>(file: string, work: () => Promise<T>): Promise<T> {
  const previous = chains.get(file) ?? Promise.resolve();
  const run = previous.then(work, work);
  chains.set(file, run.then(() => undefined, () => undefined));
  return run;
}

/**
 * JSON file store. Amounts are tagged so bigint survives a restart.
 * Swap this for a database repository when the marketplace store lands.
 * The file is not a wallet and not a key store.
 */
export class FilePaymentsStore implements PaymentsStore {
  private readonly fileFor: () => string;

  constructor(fileFor: () => string) {
    this.fileFor = fileFor;
  }

  private async load(file: string): Promise<PaymentsState> {
    try {
      return decodePaymentsState(await readFile(file, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return emptyPaymentsState();
      }
      throw error;
    }
  }

  async read(): Promise<PaymentsState> {
    const file = this.fileFor();
    return withFileLock(file, async () => clone(await this.load(file)));
  }

  async update<T>(mutate: (state: PaymentsState) => Promise<T> | T): Promise<T> {
    const file = this.fileFor();
    return withFileLock(file, async () => {
      const draft = await this.load(file);
      const result = await mutate(draft);
      await mkdir(path.dirname(file), { recursive: true });
      const temporary = `${file}.${process.pid}.tmp`;
      await writeFile(temporary, encodePaymentsState(draft));
      await rename(temporary, file);
      return clone(result);
    });
  }
}
