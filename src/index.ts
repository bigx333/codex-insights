#!/usr/bin/env npx tsx
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { scanSessionFiles } from "./scanner.js";
import { parseSession } from "./parser.js";
import { extractAllFacets } from "./facets.js";
import { aggregateData } from "./aggregate.js";
import { runAnalysis } from "./analysis.js";
import { generateReport } from "./report.js";
import type { ParsedSession } from "./types.js";

const execFileAsync = promisify(execFile);
const MIN_USER_MESSAGES = 3;
const MIN_DURATION_MINUTES = 10;

function parseArgs() {
  const args = process.argv.slice(2);
  return {
    dryRun: args.includes("--dry-run"),
    limit: (() => {
      const idx = args.indexOf("--limit");
      return idx >= 0 && args[idx + 1] ? parseInt(args[idx + 1], 10) : undefined;
    })(),
    help: args.includes("--help") || args.includes("-h"),
  };
}

async function ensureCodexAuthenticated(): Promise<void> {
  try {
    await execFileAsync("codex", ["login", "status"], {
      timeout: 15_000,
      maxBuffer: 1024 * 1024,
      env: { ...process.env },
    });
  } catch (err) {
    const error = err as NodeJS.ErrnoException & {
      code?: string | number;
      stdout?: string;
      stderr?: string;
    };
    const output = `${error.stdout || ""}\n${error.stderr || ""}`.trim();

    if (error.code === "ENOENT") {
      throw new Error("Codex CLI is not installed or not found in PATH.");
    }

    const exitCode = typeof error.code === "number" ? error.code : undefined;
    if (exitCode === 1 || /not logged in/i.test(output)) {
      throw new Error(
          "Codex CLI is not logged in. Run `codex login` (or `codex login --with-api-key`) and try again, or use --dry-run."
      );
    }

    throw new Error(`Failed to verify Codex login status.${output ? `\n${output}` : ""}`);
  }
}

async function main() {
  const startTime = Date.now();
  const opts = parseArgs();

  if (opts.help) {
    console.log(`codex-insights — Generate usage insights from Codex CLI sessions

Usage: npx tsx src/index.ts [options]

Options:
  --dry-run   Parse and count sessions without making LLM calls
  --limit N   Only process the N most recent qualifying sessions
  --help      Show this help message
`);
    return;
  }

  console.log("⚡ Codex CLI Insights Generator\n");

  if (!opts.dryRun) {
    console.log("🔐 Checking Codex CLI auth...");
    await ensureCodexAuthenticated();
    console.log("   Auth OK\n");
  }

  // Step 1: Scan for session files
  console.log("📁 Scanning for sessions...");
  const files = await scanSessionFiles();
  console.log(`   Found ${files.length} session files\n`);

  if (files.length === 0) {
    console.error("❌ No session files found in ~/.codex/sessions/");
    process.exit(1);
  }

  // Step 2: Parse sessions
  console.log("📝 Parsing sessions...");
  const sessions: ParsedSession[] = [];
  let skippedParse = 0;

  for (const file of files) {
    const session = await parseSession(file);
    if (session) {
      sessions.push(session);
    } else {
      skippedParse++;
    }
  }
  console.log(`   Parsed ${sessions.length} sessions (${skippedParse} skipped)\n`);

  // Step 3: Filter sessions
  let filtered = sessions.filter(
      (s) => s.userMessageCount >= MIN_USER_MESSAGES && s.durationMinutes >= MIN_DURATION_MINUTES
  );

  // Sort by start time descending for --limit (most recent first)
  filtered.sort((a, b) => new Date(b.startTime).getTime() - new Date(a.startTime).getTime());

  if (opts.limit && opts.limit < filtered.length) {
    console.log(`   Limiting to ${opts.limit} most recent sessions`);
    filtered = filtered.slice(0, opts.limit);
  }

  console.log(
      `🔍 Filtered: ${filtered.length} sessions qualify (≥${MIN_USER_MESSAGES} user msgs, ≥${MIN_DURATION_MINUTES} min)\n`
  );

  if (filtered.length === 0) {
    console.error("❌ No sessions meet the minimum criteria");
    process.exit(1);
  }

  if (opts.dryRun) {
    console.log("🏃 Dry run — showing top 20 sessions:\n");
    // Sort for display (most recent first)
    for (const s of filtered.slice(0, 20)) {
      const date = new Date(s.startTime).toISOString().split("T")[0];
      console.log(
          `  ${date} | ${s.projectName.padEnd(22)} | ${s.model.padEnd(14)} | ${String(s.userMessageCount).padStart(3)} usr | ${s.durationMinutes.toFixed(0).padStart(4)} min | ${String(s.toolCallCount).padStart(4)} tools`
      );
    }

    // Show aggregate overview
    const totalMin = filtered.reduce((sum, s) => sum + s.durationMinutes, 0);
    const totalMsgs = filtered.reduce((sum, s) => sum + s.userMessageCount + s.assistantMessageCount, 0);
    const models = new Map<string, number>();
    const projects = new Map<string, number>();
    for (const s of filtered) {
      models.set(s.model, (models.get(s.model) || 0) + 1);
      projects.set(s.projectName, (projects.get(s.projectName) || 0) + 1);
    }

    console.log(`\n--- Summary ---`);
    console.log(`  Sessions: ${filtered.length}`);
    console.log(`  Duration: ${(totalMin / 60).toFixed(1)} hours`);
    console.log(`  Messages: ${totalMsgs}`);
    console.log(`  Models: ${[...models.entries()].sort(([, a], [, b]) => b - a).map(([k, v]) => `${k}(${v})`).join(", ")}`);
    console.log(`  Projects: ${[...projects.entries()].sort(([, a], [, b]) => b - a).slice(0, 8).map(([k, v]) => `${k}(${v})`).join(", ")}`);

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log(`\n✅ Dry run complete in ${elapsed}s`);
    return;
  }

  // Step 4: Extract facets (with caching)
  console.log("🧠 Extracting facets (cached results will be reused)...");
  const facets = await extractAllFacets(filtered);
  console.log(`   Extracted facets for ${facets.length} sessions\n`);

  // Step 5: Aggregate stats
  console.log("📊 Aggregating stats...");
  const aggregated = aggregateData(filtered, facets);
  console.log(`   ${aggregated.total_sessions} sessions, ${aggregated.total_duration_hours.toFixed(1)} hours, ${aggregated.total_messages} messages\n`);

  // Step 6: Run analysis prompts
  console.log("🔍 Running analysis (7 prompts)...");
  const analysis = await runAnalysis(aggregated);
  console.log("   Analysis complete\n");

  // Step 7: Generate report
  console.log("📄 Generating HTML report...");
  const reportPath = await generateReport(aggregated, analysis);

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log(`\n✅ Report generated at: ${reportPath}`);
  console.log(`   Time: ${elapsed}s`);
  console.log(`   Open with: open "${reportPath}"`);
}

main().catch((err) => {
  console.error("❌ Fatal error:", err);
  process.exit(1);
});
