// @effect-diagnostics nodeBuiltinImport:off cryptoRandomUUID:off -- sync writes share the instruction store's synchronous commit boundary.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

interface FileContents {
  readonly bytes: string;
  readonly mode: number;
}

interface Change {
  readonly path: string;
  readonly before: FileContents | null;
  readonly after: FileContents | null;
}

interface Journal {
  readonly id: string;
  readonly changes: ReadonlyArray<Change>;
}

function readFile(path: string): FileContents | null {
  let stat;
  try {
    stat = NodeFS.lstatSync(path);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw cause;
  }
  if (!stat.isFile()) throw new Error(`Instruction target is not a regular file: ${path}`);
  return { bytes: NodeFS.readFileSync(path).toString("base64"), mode: stat.mode & 0o777 };
}

function sameFile(left: FileContents | null, right: FileContents | null): boolean {
  return left?.bytes === right?.bytes && left?.mode === right?.mode;
}

export function writeInstructionFileAtomically(
  path: string,
  contents: string | Buffer,
  mode?: number,
): void {
  const directory = NodePath.dirname(path);
  NodeFS.mkdirSync(directory, { recursive: true });
  const temporary = NodePath.join(directory, `.t3-instructions-${NodeCrypto.randomUUID()}.tmp`);
  const fd = NodeFS.openSync(temporary, "wx", mode);
  try {
    try {
      if (mode !== undefined) NodeFS.fchmodSync(fd, mode);
      NodeFS.writeFileSync(fd, contents);
      NodeFS.fsyncSync(fd);
    } finally {
      NodeFS.closeSync(fd);
    }
    NodeFS.renameSync(temporary, path);
  } catch (cause) {
    NodeFS.rmSync(temporary, { force: true });
    throw cause;
  }
}

function apply(path: string, contents: FileContents | null): void {
  if (contents === null) NodeFS.unlinkSync(path);
  else writeInstructionFileAtomically(path, Buffer.from(contents.bytes, "base64"), contents.mode);
}

function rollback(changes: ReadonlyArray<Change>): void {
  const errors: unknown[] = [];
  for (const change of changes.toReversed()) {
    try {
      if (sameFile(readFile(change.path), change.after)) apply(change.path, change.before);
    } catch (cause) {
      errors.push(cause);
    }
  }
  if (errors.length > 0) throw new AggregateError(errors, "Could not restore instruction targets.");
}

export class InstructionSyncTransaction {
  private readonly changes = new Map<string, Change>();
  private readonly originals = new Map<string, FileContents | null>();

  private readonly journalPath: string;

  constructor(journalPath: string) {
    this.journalPath = journalPath;
  }

  read(path: string): string | null {
    const contents = this.current(path);
    return contents === null ? null : Buffer.from(contents.bytes, "base64").toString("utf8");
  }

  stage(path: string, body: string | null): void {
    const earlier = this.changes.get(path);
    const before = this.original(path);
    const after =
      body === null
        ? null
        : {
            bytes: Buffer.from(body, "utf8").toString("base64"),
            mode: (earlier?.after ?? before)?.mode ?? 0o666 & ~process.umask(),
          };
    this.changes.set(path, { path, before, after });
  }

  private original(path: string): FileContents | null {
    const saved = this.originals.get(path);
    if (saved !== undefined) return saved;
    const contents = readFile(path);
    this.originals.set(path, contents);
    return contents;
  }

  private current(path: string): FileContents | null {
    const change = this.changes.get(path);
    return change === undefined ? this.original(path) : change.after;
  }

  commit(saveIndex: (id?: string) => void): void {
    const changes = [...this.changes.values()].filter(
      ({ before, after }) => !sameFile(before, after),
    );
    if (changes.length === 0) {
      saveIndex();
      return;
    }
    const id = NodeCrypto.randomUUID();
    const journal: Journal = { id, changes };
    writeInstructionFileAtomically(this.journalPath, JSON.stringify(journal), 0o600);
    const applied: Change[] = [];
    try {
      for (const change of changes) {
        if (!sameFile(readFile(change.path), change.before)) {
          throw new Error(`Instruction target changed during sync: ${change.path}`);
        }
        apply(change.path, change.after);
        applied.push(change);
      }
      saveIndex(id);
    } catch (cause) {
      try {
        rollback(applied);
        NodeFS.unlinkSync(this.journalPath);
      } catch (rollbackCause) {
        throw new AggregateError([cause, rollbackCause], "Instruction sync and rollback failed.", {
          cause: rollbackCause,
        });
      }
      throw cause;
    }
    NodeFS.unlinkSync(this.journalPath);
  }

  static recover(journalPath: string, committedId: string | undefined): void {
    if (!NodeFS.existsSync(journalPath)) return;
    const journal = JSON.parse(NodeFS.readFileSync(journalPath, "utf8")) as Journal;
    // The index is the commit record. Roll back only content still matching the interrupted sync.
    if (journal.id !== committedId) rollback(journal.changes);
    NodeFS.unlinkSync(journalPath);
  }
}
