/** `hiai-observe doctor`: checks the setup of coding agents on this machine. */
import { homedir } from "node:os";
import { ENVIRONMENT_PATTERN } from "./contract.js";
import { formatReport } from "./format.js";
import { ALL_FILTERS, LaunchError, scan } from "./scan.js";
import type { Filter, Report } from "./types.js";
import { UploadError, upload } from "./upload.js";

export const DOCTOR_HELP = `
hiai-observe doctor — Check Skills, MCP settings and plugins of coding agents

Usage: hiai-observe doctor [options]

Reads files only. It starts no server, hook or command, and sends nothing
unless you add --upload.
Without --root it checks the settings of Codex and Claude Code in your home
folder and in the current project.

Options:
  --root <folder>        Check only this folder
  --skills               Check Skills
  --mcp                  Check MCP servers
  --plugins              Check plugins
                         (filters add up, no filter means all three)
  --json                 Print one JSON report
  --upload               Send a summary to HIAI_OBSERVE_URL with HIAI_OBSERVE_API_KEY:
                         codes, counts and keyed hashes, no names, paths or texts
  --environment <name>   Name of this machine in Observe, required with --upload
  --help, -h             Show this help

Exit codes:
  0                      No errors, or nothing to check
  1                      Errors found
  2                      The check could not start or is incomplete, or --upload failed
`;

interface Options {
  root?: string;
  filters: Filter[];
  help: boolean;
  upload: boolean;
  environment?: string;
}

function parseArgs(args: string[]): Options {
  const options: Options = { filters: [], help: false, upload: false };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] ?? "";
    const filter = ALL_FILTERS.find((name) => arg === `--${name}`);
    if (filter) options.filters.push(filter);
    else if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--root") {
      const value = args[++index];
      if (!value || value.startsWith("--")) throw new LaunchError("--root needs a folder.");
      if (options.root !== undefined) throw new LaunchError("Use --root only once.");
      options.root = value;
    } else if (arg === "--upload") options.upload = true;
    else if (arg === "--environment") {
      const value = args[++index] ?? "";
      if (!ENVIRONMENT_PATTERN.test(value)) {
        throw new LaunchError(
          "--environment needs a name of up to 63 letters, digits, dots, dashes or underscores.",
        );
      }
      options.environment = value;
    } else if (arg !== "--json") {
      // The argument itself is not repeated: it can be a pasted key.
      throw new LaunchError("Unknown option. Run hiai-observe doctor --help.");
    }
  }
  if (!options.help && options.upload !== (options.environment !== undefined)) {
    throw new LaunchError("Use --upload and --environment together.");
  }
  if (options.filters.length === 0) options.filters = ALL_FILTERS;
  return options;
}

export function exitCode({ coverage, summary }: Report): 0 | 1 | 2 {
  if (!coverage.complete) return 2;
  return summary.critical + summary.errors > 0 ? 1 : 0;
}

/** Runs the command and returns its exit code. */
export async function runDoctor(args: string[]): Promise<number> {
  const json = args.includes("--json");
  try {
    const { help, upload: send, environment, ...options } = parseArgs(args);
    if (help) {
      console.log(DOCTOR_HELP);
      return 0;
    }
    const input = { ...options, cwd: process.cwd(), home: homedir(), env: process.env };
    const report = await scan(input);
    console.log(json ? JSON.stringify(report, null, 2) : formatReport(report));
    if (send && environment) {
      // The report is already printed, so a failed upload does not lose it.
      try {
        await upload(report, { ...input, environment });
        process.stderr.write(`Sent the summary of ${environment} to Observe.\n`);
      } catch (error) {
        const reason = error instanceof UploadError ? error.message : "Unexpected error.";
        process.stderr.write(`Error: The summary was not sent. ${reason}\n`);
        return 2;
      }
    }
    return exitCode(report);
  } catch (error) {
    // Other messages can quote a path or a file.
    const message =
      error instanceof LaunchError ? error.message : "The check stopped on an unexpected error.";
    if (json) console.log(JSON.stringify({ schemaVersion: 1, error: message }, null, 2));
    else process.stderr.write(`Error: ${message}\n`);
    return 2;
  }
}
