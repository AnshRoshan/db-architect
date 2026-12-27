/** Offline T-SQL import: reads one explicitly named, bounded local DDL file.
 * Prints the typed canonical-model extension, or a fixed diagnostic code.
 * Never opens a database, executes DDL, reads environment files or logs source. */
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { parseTsqlDdl, TsqlImportError, TSQL_IMPORT_MAX_BYTES } from "../src/lib/tsql-ddl";

const usage = "Usage: bun --no-install --no-env-file scripts/import-tsql.ts --file schema.sql [--database label]\n";
class CliError extends Error {}
function argumentsOf(args: string[]) {
  const found = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i], value = args[i + 1];
    if (!["--file", "--database"].includes(key) || !value || value.startsWith("--") || found.has(key)) throw new CliError("invalid_arguments");
    found.set(key, value);
  }
  const file = found.get("--file");
  if (!file) throw new CliError("invalid_arguments");
  return { file, database: found.get("--database") };
}
function readLocal(file: string): string {
  let fd: number | undefined;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
    const info = fstatSync(fd);
    if (!info.isFile()) throw new CliError("input_unavailable");
    if (info.size > TSQL_IMPORT_MAX_BYTES) throw new CliError("input_limit");
    const bytes = Buffer.alloc(TSQL_IMPORT_MAX_BYTES + 1);
    let used = 0;
    while (used < bytes.length) {
      const n = readSync(fd, bytes, used, bytes.length - used, null);
      if (!n) break;
      used += n;
    }
    if (used > TSQL_IMPORT_MAX_BYTES) throw new CliError("input_limit");
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, used)); }
    catch { throw new CliError("invalid_encoding"); }
  } catch (e) {
    if (e instanceof CliError) throw e;
    throw new CliError("input_unavailable");
  } finally { if (fd !== undefined) closeSync(fd); }
}
try {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--help") process.stdout.write(usage);
  else {
    const { file, database } = argumentsOf(args);
    const model = parseTsqlDdl(readLocal(file), { database });
    process.stdout.write(JSON.stringify(model, null, 2) + "\n");
  }
} catch (e) {
  const code = e instanceof TsqlImportError || e instanceof CliError ? e.message : "internal_import_error";
  process.stderr.write(JSON.stringify({ error: code }) + "\n");
  process.exitCode = 2;
}
