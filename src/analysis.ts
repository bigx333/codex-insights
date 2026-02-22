import type { AggregatedData, AnalysisResults } from "./types.js";
import { llmJsonCall } from "./llm.js";

const ANALYSIS_MODEL = process.env.CODEX_INSIGHTS_MODEL || "gpt-4.1-mini"; // "gpt-4.1-mini" is not supported when using Codex with a ChatGPT account

interface AnalysisPrompt {
  key: keyof AnalysisResults;
  label: string;
  prompt: string;
}

const PROMPTS: AnalysisPrompt[] = [
  {
    key: "project_areas",
    label: "Project Areas",
    prompt: `Analyze this Codex CLI usage data and identify project areas.

RESPOND WITH ONLY A VALID JSON OBJECT:
{
  "areas": [
    {"name": "Area name", "session_count": N, "description": "2-3 sentences about what was worked on and how Codex CLI was used."}
  ]
}

Include 4-5 areas. Skip internal operations.`,
  },
  {
    key: "interaction_style",
    label: "Interaction Style",
    prompt: `Analyze this Codex CLI usage data and describe the user's interaction style.

RESPOND WITH ONLY A VALID JSON OBJECT:
{
  "narrative": "2-3 paragraphs analyzing HOW the user interacts with Codex CLI. Use second person 'you'. Describe patterns: iterate quickly vs detailed upfront specs? Interrupt often or let the agent run? Include specific examples. Use **bold** for key insights.",
  "key_pattern": "One sentence summary of most distinctive interaction style"
}`,
  },
  {
    key: "what_works",
    label: "What Works",
    prompt: `Analyze this Codex CLI usage data and identify what's working well for this user. Use second person ("you").

RESPOND WITH ONLY A VALID JSON OBJECT:
{
  "intro": "1 sentence of context",
  "impressive_workflows": [
    {"title": "Short title (3-6 words)", "description": "2-3 sentences describing the impressive workflow or approach. Use 'you' not 'the user'."}
  ]
}

Include 3 impressive workflows.`,
  },
  {
    key: "friction_analysis",
    label: "Friction Analysis",
    prompt: `Analyze this Codex CLI usage data and identify friction points for this user. Use second person ("you").

RESPOND WITH ONLY A VALID JSON OBJECT:
{
  "intro": "1 sentence summarizing friction patterns",
  "categories": [
    {"category": "Concrete category name", "description": "1-2 sentences explaining this category and what could be done differently. Use 'you' not 'the user'.", "examples": ["Specific example with consequence", "Another example"]}
  ]
}

Include 3 friction categories with 2 examples each.`,
  },
  {
    key: "suggestions",
    label: "Suggestions",
    prompt: `Analyze this Codex CLI usage data and suggest improvements.

## CODEX CLI FEATURES REFERENCE (pick from these for features_to_try):
1. **AGENTS.md**: Define repo-level instructions that Codex reads automatically.
   - How to use: Create AGENTS.md at repo root with conventions, rules, and workflows.
   - Good for: enforcing coding standards, preventing common mistakes, project-specific guidance.

2. **Full Auto Mode**: Run Codex with full-auto approval for autonomous work.
   - How to use: Set approval mode to "full-auto" for trusted tasks.
   - Good for: batch operations, automated refactoring, CI-style runs.

3. **Custom Instructions**: Set persistent user instructions in ~/.codex/instructions.md.
   - How to use: Create the file with your preferences (style, tooling, patterns).
   - Good for: consistent behavior across all projects.

4. **Headless Mode**: Run Codex non-interactively from scripts.
   - How to use: Pipe prompts or use --quiet mode for scripted workflows.
   - Good for: CI/CD integration, batch tasks.

5. **MCP Servers**: Connect external tools via Model Context Protocol.
   - How to use: Configure MCP servers in settings for database access, API integration, etc.
   - Good for: connecting to external services, databases, documentation.

RESPOND WITH ONLY A VALID JSON OBJECT:
{
  "agents_md_additions": [
    {"addition": "A specific line or block to add to AGENTS.md based on workflow patterns.", "why": "1 sentence explaining why this would help based on actual sessions", "prompt_scaffold": "Instructions for where to add this in AGENTS.md."}
  ],
  "features_to_try": [
    {"feature": "Feature name from CODEX CLI FEATURES REFERENCE above", "one_liner": "What it does", "why_for_you": "Why this would help YOU based on your sessions", "example_code": "Actual command or config to copy"}
  ],
  "usage_patterns": [
    {"title": "Short title", "suggestion": "1-2 sentence summary", "detail": "3-4 sentences explaining how this applies to YOUR work", "copyable_prompt": "A specific prompt to copy and try"}
  ]
}

IMPORTANT for agents_md_additions: PRIORITIZE instructions that appear MULTIPLE TIMES in the user data. If user told the agent the same thing in 2+ sessions, that's a PRIME candidate.

IMPORTANT for features_to_try: Pick 2-3 from the CODEX CLI FEATURES REFERENCE above. Include 2-3 items for each category.`,
  },
  {
    key: "on_the_horizon",
    label: "On the Horizon",
    prompt: `Analyze this Codex CLI usage data and identify future opportunities.

RESPOND WITH ONLY A VALID JSON OBJECT:
{
  "intro": "1 sentence about evolving AI-assisted development",
  "opportunities": [
    {"title": "Short title (4-8 words)", "whats_possible": "2-3 ambitious sentences about autonomous workflows", "how_to_try": "1-2 sentences mentioning relevant tooling", "copyable_prompt": "Detailed prompt to try"}
  ]
}

Include 3 opportunities. Think BIG - autonomous workflows, parallel agents, iterating against tests.`,
  },
  {
    key: "fun_ending",
    label: "Fun Ending",
    prompt: `Analyze this Codex CLI usage data and find a memorable moment.

RESPOND WITH ONLY A VALID JSON OBJECT:
{
  "headline": "A memorable QUALITATIVE moment from the transcripts - not a statistic. Something human, funny, or surprising.",
  "detail": "Brief context about when/where this happened"
}

Find something genuinely interesting or amusing from the session summaries.`,
  },
];

function buildUserContent(data: AggregatedData): string {
  const topGoals = Object.entries(data.goal_breakdown)
    .sort(([, a], [, b]) => b - a)
    .slice(0, 10)
    .map(([k, v]) => `  ${k}: ${v}`)
    .join("\n");

  const topFriction = Object.entries(data.friction_breakdown)
    .sort(([, a], [, b]) => b - a)
    .slice(0, 8)
    .map(([k, v]) => `  ${k}: ${v}`)
    .join("\n");

  const satisfaction = Object.entries(data.satisfaction_breakdown)
    .map(([k, v]) => `  ${k}: ${v}`)
    .join("\n");

  const outcomes = Object.entries(data.outcomes_breakdown)
    .map(([k, v]) => `  ${k}: ${v}`)
    .join("\n");

  const strengths = Object.entries(data.strengths_breakdown)
    .sort(([, a], [, b]) => b - a)
    .slice(0, 8)
    .map(([k, v]) => `  ${k}: ${v}`)
    .join("\n");

  const models = Object.entries(data.models_used)
    .sort(([, a], [, b]) => b - a)
    .map(([k, v]) => `  ${k}: ${v} sessions`)
    .join("\n");

  const projects = Object.entries(data.projects)
    .sort(([, a], [, b]) => b - a)
    .slice(0, 10)
    .map(([k, v]) => `  ${k}: ${v} sessions`)
    .join("\n");

  // Include a sample of session summaries (last 100)
  const summaries = data.session_summaries.slice(-100).join("\n");

  return `CODEX CLI USAGE DATA
====================

Period: ${data.date_range.start} to ${data.date_range.end}
Total sessions: ${data.total_sessions}
Total messages: ${data.total_messages}
Total duration: ${data.total_duration_hours.toFixed(1)} hours
Total tokens: ${data.total_tokens.toLocaleString()}

MODELS USED:
${models}

PROJECTS:
${projects}

GOAL BREAKDOWN:
${topGoals}

SATISFACTION:
${satisfaction}

FRICTION:
${topFriction}

OUTCOMES:
${outcomes}

STRENGTHS:
${strengths}

SESSION SUMMARIES (most recent):
${summaries}`;
}

/**
 * Run all 7 analysis prompts and return results.
 */
export async function runAnalysis(data: AggregatedData): Promise<AnalysisResults> {
  const userContent = buildUserContent(data);
  const results: Partial<AnalysisResults> = {};

  for (const { key, label, prompt } of PROMPTS) {
    console.log(`  🔍 Analyzing: ${label}...`);
    try {
      results[key] = await llmJsonCall(prompt, userContent, ANALYSIS_MODEL);
    } catch (err) {
      console.warn(`  ⚠ Failed ${label}: ${err}`);
      results[key] = { error: `Failed to generate: ${err}` };
    }
  }

  return results as AnalysisResults;
}
