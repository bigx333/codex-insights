import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const execFileAsync = promisify(execFile);

const DEFAULT_MODEL = process.env.CODEX_INSIGHTS_MODEL || "gpt-5.2";

/**
 * Call codex exec with a prompt and return the text output.
 */
async function codexExec(prompt: string, model = DEFAULT_MODEL): Promise<string> {
  const outFile = join(tmpdir(), `codex-insights-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`);

  try {
    // Pass prompt via stdin to avoid command line length limits
    const child = execFileAsync("codex", [
      "exec",
      "-m", model,
      "-o", outFile,
      "--skip-git-repo-check",
      "-s", "read-only",
    ], {
      timeout: 120_000,
      maxBuffer: 10 * 1024 * 1024,
      env: { ...process.env },
    });

    // Write prompt to stdin
    if (child.child.stdin) {
      child.child.stdin.write(prompt);
      child.child.stdin.end();
    }

    await child;

    const { readFileSync } = await import("node:fs");
    return readFileSync(outFile, "utf-8").trim();
  } finally {
    try { unlinkSync(outFile); } catch {}
  }
}

/**
 * Call the LLM via codex exec with a prompt that demands JSON-only output.
 * Retries once on parse failure.
 */
export async function llmJsonCall<T>(
  systemPrompt: string,
  userContent: string,
  model = DEFAULT_MODEL
): Promise<T> {
  const fullPrompt = `${systemPrompt}\n\n---\n\n${userContent}\n\nRESPOND WITH ONLY A VALID JSON OBJECT. No markdown, no code fences, just raw JSON.`;

  for (let attempt = 0; attempt < 2; attempt++) {
    const text = await codexExec(fullPrompt, model);

    // Try to extract JSON from the response (codex may wrap it)
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      if (attempt === 0) {
        console.warn("  ⚠ No JSON found in response, retrying...");
        continue;
      }
      throw new Error(`No JSON object found in LLM response: ${text.substring(0, 200)}`);
    }

    try {
      return JSON.parse(jsonMatch[0]) as T;
    } catch {
      if (attempt === 0) {
        console.warn("  ⚠ JSON parse failed, retrying...");
        continue;
      }
      throw new Error(`Failed to parse LLM JSON response: ${text.substring(0, 200)}`);
    }
  }

  throw new Error("Unreachable");
}

/**
 * Summarize a long transcript chunk.
 */
export async function summarizeChunk(chunk: string): Promise<string> {
  const prompt = `Summarize this portion of a Codex CLI session transcript. Focus on:
1. What the user asked for
2. What the agent did (tools used, files modified)
3. Any friction or issues
4. The outcome

Keep it concise - 3-5 sentences. Preserve specific details like file names, error messages, and user feedback.

TRANSCRIPT:
${chunk}`;

  return codexExec(prompt);
}
