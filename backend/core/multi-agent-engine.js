"use strict";

/**
 * IRHCF MULTI-AGENT EXECUTION ENGINE
 *
 * Specialists are coordinated through the existing central execution engine.
 * This module does not create provider clients, bypass authorization, or mutate
 * production state. The Master Agent remains the final synthesizer.
 */

function clean(value, max = 8000) {
  return String(value ?? "").replace(/\u0000/g, "").trim().slice(0, max);
}

function recommendedSpecialistCount(team, options = {}) {
  const requestedMinimum = Number(options.minimum);
  const requestedMaximum = Number(options.maximum);
  const minimum = Number.isFinite(requestedMinimum)
    ? Math.max(1, Math.min(8, Math.trunc(requestedMinimum))) : 5;
  const maximum = Number.isFinite(requestedMaximum)
    ? Math.max(minimum, Math.min(8, Math.trunc(requestedMaximum))) : 8;
  // The configured count is only a hint; never recommend agents that do not
  // exist in the actual specialist registry. A missing registry means zero
  // executable specialists, not an imaginary default team.
  const availableCount = Array.isArray(team?.specialists)
    ? team.specialists.filter(item => item && typeof item.id === "string" && item.id.trim()).length
    : 0;
  return Math.min(availableCount, maximum);
}

function selectSpecialists(team, maxSpecialists = 6, task = "") {
  const specialists = Array.isArray(team?.specialists) ? team.specialists : [];
  const taskText = clean(task, 4000).toLowerCase();
  const qualityFirst = ["requirements", "security", "testing"];
  let taskSpecific = ["verification", "architecture", "research", "backend", "frontend", "user_care"];

  if (/video|film|movie|clip|reel/.test(taskText)) {
    taskSpecific = ["video_generation", "editing", "audio_processing", "render", "media", "research", "user_care"];
  } else if (/music|song|audio|voice|sound|podcast/.test(taskText)) {
    taskSpecific = ["composition", "audio_processing", "mixing", "mastering", "voice", "research"];
  } else if (/image|photo|picture|logo|poster|thumbnail/.test(taskText)) {
    taskSpecific = ["image_direction", "visual_direction", "research", "quality_verification", "user_care"];
  } else if (/file|document|pdf|spreadsheet|upload|download/.test(taskText)) {
    taskSpecific = ["file_operations", "document_analysis", "document_generation", "format_validation", "research"];
  } else if (/link|url|web research|find sources|source/.test(taskText)) {
    taskSpecific = ["links", "research", "source_evaluation", "fact_checking", "synthesis"];
  } else if (/website|web app|frontend|interface|ui|design|e-commerce|ecommerce|payment|gucururizaho|ubucuruzi/.test(taskText)) {
    taskSpecific = ["frontend", "architecture", "backend", "research", "security", "testing"];
  } else if (/api|backend|database|server|authentication|security|code|software|application/.test(taskText)) {
    taskSpecific = ["architecture", "backend", "frontend", "research", "media"];
  } else if (/research|compare|evidence|sources|investigate/.test(taskText)) {
    taskSpecific = ["research", "source_evaluation", "fact_checking", "synthesis", "verification"];
  }

  const preferred = [...new Set([...qualityFirst, ...taskSpecific, "verification"])];
  const ranked = [...specialists].sort((a, b) => {
    const ai = preferred.indexOf(a.id);
    const bi = preferred.indexOf(b.id);
    return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi);
  });
  return ranked.slice(0, Math.max(1, Math.min(8, Number(maxSpecialists) || 6)));
}

function buildSpecialistMessages(task, specialist, sharedContext = "") {
  return [
    {
      role: "system",
      content: [
        "You are a specialist agent inside Nkwasibwe IRHCF.",
        "You do not execute external side effects.",
        "You own only your assigned specialty.",
        "Return a concise, actionable engineering/analysis brief for the Master Agent.",
        "State assumptions explicitly and identify risks or missing capabilities.",
        "",
        `SPECIALTY: ${clean(specialist?.id, 100)}`,
        `ROLE: ${clean(specialist?.description, 1000)}`
      ].join("\n")
    },
    {
      role: "user",
      content: [
        "MAIN TASK:",
        clean(task, 3000),
        "",
        "SHARED CONTEXT:",
        clean(sharedContext, 800),
        "",
        "Produce your specialist brief. Do not claim an action was performed unless the brief is only describing a plan."
      ].join("\n")
    }
  ];
}

function isSoftwareBuildTask(task) {
  return /website|web app|web application|software|application|e-commerce|ecommerce|payment|backend|frontend|api|database|gucururizaho|ubucuruzi|urubuga/i.test(clean(task, 4000));
}

async function runSpecialistTeam({
  task,
  team,
  executionEngine,
  userId = null,
  taskId = null,
  taskRunId = null,
  sharedContext = "",
  maxSpecialists = 6,
  zeroCostOnly = false
} = {}) {
  if (!executionEngine || typeof executionEngine.execute !== "function") {
    throw new Error("Multi-agent execution requires the central execution engine.");
  }

  const softwareBuild = isSoftwareBuildTask(task);
  // Software builds need time/token budget for the Master Agent to create actual
  // files. Eight simultaneous specialist calls exhausted Groq TPM and yielded
  // truncated briefs, so keep this path to four specialists and two concurrent calls.
  const specialistLimit = softwareBuild ? Math.min(4, Number(maxSpecialists) || 4) : maxSpecialists;
  const selected = selectSpecialists(team, specialistLimit, task);

  const executeSpecialist = async (specialist) => {
    try {
      const execution = await executionEngine.execute({
        action: "generate_text",
        capabilities: ["response_generation"],
        authorized: false,
        userId,
        taskId,
        taskRunId,
        input: {
          messages: buildSpecialistMessages(task, specialist, sharedContext),
          options: { temperature: 0.2, maxTokens: softwareBuild ? 500 : 350 }
        },
        metadata: { source: "multi-agent-team", specialist: specialist.id, ...(zeroCostOnly === true ? { zeroCostOnly: true } : {}) }
      });

      // A provider can return diagnostic text alongside a failure envelope.
      // Never convert that error payload into a successful specialist brief.
      const failure = execution?.success === false
        ? (execution.error || execution.message || "Execution engine reported failure.")
        : execution?.result?.success === false
          ? (execution.result.error || execution.result.message || "Provider reported failure.")
          : execution?.error
            ? execution.error
            : null;
      if (failure) {
        const failureMessage = typeof failure === "string"
          ? failure
          : failure.message || failure.code || JSON.stringify(failure);
        return {
          specialist: specialist.id, description: specialist.description,
          provider: execution?.provider || null, model: execution?.model || null,
          status: "failed", error: clean(failureMessage, 1000)
        };
      }

      const rawBrief = execution?.result?.choices?.[0]?.message?.content ??
        execution?.result?.output_text ?? execution?.result?.content ?? execution?.result;
      const brief = typeof rawBrief === "string" ? clean(rawBrief, 2500) :
        rawBrief == null ? "" : clean(JSON.stringify(rawBrief), 2500);

      if (execution?.verification?.verified === false) {
        return {
          specialist: specialist.id, description: specialist.description,
          provider: execution?.provider || null, model: execution?.model || null,
          status: "failed", error: clean(execution.verification.reason || "Specialist output failed verification.", 1000)
        };
      }
      if (!brief) {
        return {
          specialist: specialist.id, description: specialist.description,
          provider: execution?.provider || null, model: execution?.model || null,
          status: "failed", error: "Specialist provider returned an empty brief."
        };
      }
      return {
        specialist: specialist.id, description: specialist.description,
        provider: execution?.provider || null, model: execution?.model || null,
        brief, status: "completed"
      };
    } catch (error) {
      return {
        specialist: specialist.id, description: specialist.description, status: "failed",
        error: clean(error?.message || String(error), 1000)
      };
    }
  };

  let results;
  if (softwareBuild) {
    // Small batches avoid a burst of requests against providers with low free-tier
    // token-per-minute quotas. Results still follow the deterministic team order.
    results = [];
    for (let index = 0; index < selected.length; index += 2) {
      const batch = selected.slice(index, index + 2);
      results.push(...await Promise.all(batch.map(executeSpecialist)));
    }
  } else {
    // Other tasks retain parallel execution for lower wall-clock latency.
    results = await Promise.all(selected.map(executeSpecialist));
  }

  return {
    mode: "specialist_team",
    teamTypes: Array.isArray(team?.teamTypes) ? team.teamTypes : [],
    supervisors: Array.isArray(team?.supervisors) ? team.supervisors : [],
    selectedSpecialists: selected.map(item => item.id),
    completed: results.filter(item => item.status === "completed").length,
    failed: results.filter(item => item.status === "failed").length,
    results
  };
}

function formatSpecialistBriefs(teamExecution) {
  if (!teamExecution || !Array.isArray(teamExecution.results)) return "";
  const completed = teamExecution.results.filter(item => item.status === "completed" && item.brief);
  if (!completed.length) return "";
  return completed.map(item => [`[SPECIALIST: ${item.specialist}]`, item.brief].join("\n"))
    .join("\n\n").slice(0, 9000);
}

module.exports = {
  selectSpecialists,
  recommendedSpecialistCount,
  buildSpecialistMessages,
  runSpecialistTeam,
  formatSpecialistBriefs
};
