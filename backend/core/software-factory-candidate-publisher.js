"use strict";

const HASH = /^[a-f0-9]{40}$/i;

function clean(value, max = 1000) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
}

function createSoftwareFactoryCandidatePublisher({ githubClient, repositoryAdapter, baseBranch = "main" } = {}) {
  if (!githubClient || typeof githubClient.verifyInstallation !== "function" ||
      typeof githubClient.getRepository !== "function" ||
      typeof githubClient.getBranchRef !== "function" ||
      typeof githubClient.getFile !== "function" ||
      typeof githubClient.createBranch !== "function" ||
      typeof githubClient.putFile !== "function" ||
      typeof githubClient.createPullRequest !== "function") {
    throw new TypeError("Candidate publisher requires a fully capable GitHub App client");
  }
  if (!repositoryAdapter || typeof repositoryAdapter.readCandidateFiles !== "function") {
    throw new TypeError("Candidate publisher requires an isolated candidate repository reader");
  }

  async function publish({ taskId, metadata = {}, candidate = {}, validation = {}, signal = null } = {}) {
    const id = String(taskId || "").trim();
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) {
      return Object.freeze({ status: "blocked", code: "SF_PUBLISH_TASK_ID_INVALID", reason: "Candidate task ID is invalid." });
    }
    if (candidate.status !== "staged_for_review" || !candidate.candidateId) {
      return Object.freeze({ status: "not_applicable", reason: "No staged candidate is available." });
    }
    if (validation.staticChecksExecuted !== true ||
        !["passed", "static_checks_passed_sandbox_blocked"].includes(validation.status)) {
      return Object.freeze({
        status: "blocked",
        code: "SF_PUBLISH_STATIC_CHECKS_REQUIRED",
        reason: "Draft publication requires successful static validation; isolated tests are not implied."
      });
    }
    if (signal?.aborted) return Object.freeze({ status: "cancelled", reason: "Candidate publication was cancelled." });

    try {
      const verification = await githubClient.verifyInstallation();
      if (verification?.verified !== true) {
        return Object.freeze({ status: "blocked", code: "SF_GITHUB_APP_NOT_VERIFIED", reason: "GitHub App installation and write permissions were not verified." });
      }
      const repository = await githubClient.getRepository();
      const targetBase = clean(repository?.default_branch || baseBranch, 120);
      const baseRef = await githubClient.getBranchRef({ branch: targetBase });
      const baseSha = String(baseRef?.object?.sha || "");
      if (!HASH.test(baseSha)) {
        return Object.freeze({ status: "blocked", code: "SF_GITHUB_BASE_REF_INVALID", reason: "The target branch did not return a valid commit SHA." });
      }
      const branch = "research/irhcf-candidate-" + id;
      if (signal?.aborted) return Object.freeze({ status: "cancelled", reason: "Candidate publication was cancelled." });
      let existingBranchSha = baseSha;
      try {
        await githubClient.createBranch({ branch, fromSha: baseSha });
      } catch (error) {
        if (Number(error?.status) !== 422) throw error;
        const existing = await githubClient.getBranchRef({ branch });
        existingBranchSha = String(existing?.object?.sha || "");
        if (!HASH.test(existingBranchSha)) throw error;
      }

      const files = await repositoryAdapter.readCandidateFiles(candidate.candidateId, candidate.files || []);
      if (!Array.isArray(files) || files.length < 1 || files.length > 100) {
        return Object.freeze({ status: "blocked", code: "SF_PUBLISH_FILE_SET_INVALID", reason: "Candidate file set is empty or exceeds the publication limit." });
      }
      const commits = [];
      for (const file of files) {
        if (signal?.aborted) return Object.freeze({ status: "cancelled", branch, reason: "Candidate publication was cancelled." });
        const path = clean(file?.name, 240);
        const content = typeof file?.content === "string" ? file.content : null;
        if (!path || content === null) {
          return Object.freeze({ status: "blocked", code: "SF_PUBLISH_FILE_INVALID", branch, reason: "Candidate contains a file without a safe path and complete text content." });
        }
        const existing = await githubClient.getFile({ path, ref: branch });
        const existingContent = typeof existing?.content === "string"
          ? Buffer.from(existing.content.replace(/\s/g, ""), "base64").toString("utf8")
          : null;
        if (existingContent === content) continue;
        const written = await githubClient.putFile({
          branch,
          path,
          content,
          sha: existing?.sha || null,
          message: "IRHCF research candidate " + id + ": update " + path
        });
        commits.push({ path, sha: written?.commit?.sha || null });
      }
      if (!files.length || (!commits.length && existingBranchSha === baseSha)) {
        return Object.freeze({ status: "blocked", code: "SF_PUBLISH_NO_CHANGES", branch, reason: "No new candidate file changes were available to publish." });
      }

      const sandboxPassed = validation.status === "passed" && validation.testsExecuted === true &&
        validation.sandboxExecuted === true;
      const body = [
        "## Nkwasibwe IRHCF autonomous research candidate",
        "",
        "This is an automatically prepared **draft** candidate from a source-linked, multi-specialist research review.",
        "",
        "- Research review task: " + clean(metadata.researchReviewTaskId, 100),
        "- Research source: " + clean(metadata.researchSourceUrl, 1000),
        "- Software Factory task: " + id,
        "- Static validation: passed",
        "- Isolated sandbox tests: " + (sandboxPassed ? "passed with verified attestation" : "not executed or not verified; GitHub Actions CI must run"),
        "",
        "### Safety boundary",
        "- This PR is not auto-merged.",
        "- This PR is not deployed or published.",
        "- Production repository state is unchanged by candidate staging.",
        "- Human review and passing CI are required before any promotion."
      ].join("\n");
      try {
        const pr = await githubClient.createPullRequest({
          title: "[IRHCF Research Candidate] " + id,
          head: branch,
          base: targetBase,
          body
        });
        return Object.freeze({
          status: "draft_pr_created",
          taskId: id,
          branch,
          pullRequestNumber: pr?.number || null,
          pullRequestUrl: pr?.html_url || null,
          draft: pr?.draft === true,
          filesPublished: commits.length,
          sandboxTestsPassed: sandboxPassed,
          merged: false,
          deployed: false
        });
      } catch (error) {
        if (Number(error?.status) === 422) {
          return Object.freeze({
            status: "draft_pr_may_already_exist",
            taskId: id,
            branch,
            filesPublished: commits.length,
            sandboxTestsPassed: sandboxPassed,
            merged: false,
            deployed: false,
            reason: "GitHub rejected duplicate or conflicting draft pull request creation."
          });
        }
        throw error;
      }
    } catch (error) {
      return Object.freeze({
        status: "blocked",
        code: String(error?.code || "SF_GITHUB_CANDIDATE_PUBLISH_FAILED").slice(0, 100),
        reason: clean(error?.message || "Candidate draft publication failed.", 500),
        merged: false,
        deployed: false
      });
    }
  }

  return Object.freeze({ publish });
}

module.exports = { createSoftwareFactoryCandidatePublisher };
