import type { ParsedSession, SessionFacets, AggregatedData } from "./types.js";

function mergeCountMaps(target: Record<string, number>, source: Record<string, number> | undefined | null): void {
  // safeguard to prevent breaking
  if (!source) return;
  for (const [key, val] of Object.entries(source)) {
    if (typeof val === "number" && val > 0) {
      target[key] = (target[key] || 0) + val;
    }
  }
}

/**
 * Aggregate stats from parsed sessions and their facets.
 */
export function aggregateData(
  sessions: ParsedSession[],
  facets: SessionFacets[]
): AggregatedData {
  const facetMap = new Map(facets.map((f) => [f.session_id, f]));

  // Compute date range
  const times = sessions.map((s) => new Date(s.startTime).getTime()).sort((a, b) => a - b);
  const dateRange = {
    start: times.length > 0 ? new Date(times[0]).toISOString().split("T")[0] : "",
    end: times.length > 0 ? new Date(times[times.length - 1]).toISOString().split("T")[0] : "",
  };

  // Aggregate basic stats
  let totalMessages = 0;
  let totalDurationMinutes = 0;
  let totalTokens = 0;
  const modelsUsed: Record<string, number> = {};
  const projects: Record<string, number> = {};

  for (const s of sessions) {
    totalMessages += s.userMessageCount + s.assistantMessageCount;
    totalDurationMinutes += s.durationMinutes;
    totalTokens += s.totalTokens;
    modelsUsed[s.model] = (modelsUsed[s.model] || 0) + 1;
    projects[s.projectName] = (projects[s.projectName] || 0) + 1;
  }

  // Aggregate facet data
  const goalBreakdown: Record<string, number> = {};
  const satisfactionBreakdown: Record<string, number> = {};
  const frictionBreakdown: Record<string, number> = {};
  const outcomesBreakdown: Record<string, number> = {};
  const strengthsBreakdown: Record<string, number> = {};
  const sessionSummaries: string[] = [];

  for (const s of sessions) {
    const f = facetMap.get(s.id);
    if (!f) continue;

    // Skip warmup_minimal from aggregation
    if (f.goal_categories.warmup_minimal && Object.keys(f.goal_categories).length === 1) {
      continue;
    }

    mergeCountMaps(goalBreakdown, f.goal_categories);
    mergeCountMaps(satisfactionBreakdown, f.user_satisfaction_counts);
    mergeCountMaps(frictionBreakdown, f.friction_counts);
    mergeCountMaps(outcomesBreakdown, f.outcomes);
    mergeCountMaps(strengthsBreakdown, f.strengths);

    if (f.brief_summary) {
      sessionSummaries.push(
        `[${s.projectName}] (${s.model}, ${s.durationMinutes.toFixed(0)}min) ${f.brief_summary}`
      );
    }
  }

  // Remove warmup_minimal from goal breakdown
  delete goalBreakdown["warmup_minimal"];

  return {
    total_sessions: sessions.length,
    total_messages: totalMessages,
    total_duration_hours: totalDurationMinutes / 60,
    total_tokens: totalTokens,
    date_range: dateRange,
    models_used: modelsUsed,
    projects,
    goal_breakdown: goalBreakdown,
    satisfaction_breakdown: satisfactionBreakdown,
    friction_breakdown: frictionBreakdown,
    outcomes_breakdown: outcomesBreakdown,
    strengths_breakdown: strengthsBreakdown,
    session_summaries: sessionSummaries,
  };
}
