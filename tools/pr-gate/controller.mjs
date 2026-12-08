import { assess, canMerge, repository, statusContext } from "./policy.mjs";

export async function run({ github, context, core, phase, verification, plan, enabled }) {
  const { owner, repo } = context.repo;
  if (`${owner}/${repo}` !== repository) throw new Error("Unexpected repository");
  const pull_number = context.payload.pull_request.number;
  const api = { owner, repo };
  const live = (await github.rest.pulls.get({ ...api, pull_number })).data;
  if (
    live.base.ref !== "dev" ||
    live.head.repo?.full_name !== repository ||
    live.user.login !== owner
  ) {
    core.setOutput("run", "false");
    return;
  }
  const files = await github.paginate(github.rest.pulls.listFiles, {
    ...api,
    pull_number,
    per_page: 100,
  });
  const decision = assess(live, files);
  const reviews = await github.paginate(github.rest.pulls.listReviews, {
    ...api,
    pull_number,
    per_page: 100,
  });
  const latest = new Map();
  for (const review of reviews) {
    if (["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state))
      latest.set(review.user.login, review.state);
  }
  if ([...latest.values()].includes("CHANGES_REQUESTED")) {
    decision.automatic = false;
    decision.reasons.push("A reviewer requested changes");
  }
  const currentBase = (await github.rest.git.getRef({ ...api, ref: "heads/dev" })).data.object.sha;
  const url = `${context.serverUrl}/${repository}/actions/runs/${context.runId}`;
  const status = (state, description) =>
    github.rest.repos.createCommitStatus({
      ...api,
      sha: live.head.sha,
      context: statusContext,
      state,
      description,
      target_url: url,
    });
  if (phase === "plan") {
    if (live.state !== "open" || live.draft || live.labels.some((l) => l.name === "gate:hold")) {
      await status("pending", "Paused: draft, closed PR or gate:hold");
      core.setOutput("run", "false");
      return;
    }
    if (context.payload.pull_request.head.sha !== live.head.sha) {
      core.setOutput("run", "false");
      return;
    }
    await status("pending", "Checking a fixed candidate; no LLM review in this pilot");
    const merge = live.merge_commit_sha;
    if (!merge || live.mergeable === false)
      throw new Error("Merge candidate unavailable; resolve conflicts and update the PR");
    const commit = (await github.rest.git.getCommit({ ...api, commit_sha: merge })).data;
    if (
      commit.parents.length !== 2 ||
      commit.parents[0].sha !== currentBase ||
      commit.parents[1].sha !== live.head.sha
    )
      throw new Error("Merge candidate is stale; update or rerun this PR");
    core.setOutput("plan", JSON.stringify({ head: live.head.sha, base: currentBase, merge }));
    core.setOutput("run", "true");
    core.summary
      .addHeading("Deterministic review")
      .addRaw(`PR #${pull_number}; HEAD ${live.head.sha}; dev ${currentBase}.\n\n`)
      .addRaw(
        decision.automatic
          ? "Eligible for automatic merge after verification.\n"
          : decision.reasons.join("\n\n"),
      )
      .addRaw("\n\nSemantic Agent Review is not enabled.");
    await core.summary.write();
    return;
  }
  if (live.head.sha !== plan.head || live.state !== "open") return;
  if (currentBase !== plan.base || live.base.sha !== plan.base) {
    await status("pending", "dev changed: update the branch and rerun verification");
    return;
  }
  if (verification !== "success") {
    await status("failure", "Verification did not complete successfully; merge blocked");
    return;
  }
  await status("success", "Deterministic checks passed; semantic Agent Review not enabled");
  const marker = "<!-- pakka-pr-gate -->";
  const body =
    `${marker}\nDeterministic review of \`${plan.head}\` against dev \`${plan.base}\`: checks passed.\n\n` +
    (decision.automatic && enabled
      ? "Eligible for automatic merge."
      : `Manual merge / paused: ${decision.reasons.join("; ") || "gate disabled"}.`) +
    `\n\nSemantic Agent Review is not enabled. [Verification](${url}).`;
  const comments = await github.paginate(github.rest.issues.listComments, {
    ...api,
    issue_number: pull_number,
    per_page: 100,
  });
  const previous = comments.find(
    (c) => c.user.login === "github-actions[bot]" && c.body?.startsWith(marker),
  );
  if (previous) await github.rest.issues.updateComment({ ...api, comment_id: previous.id, body });
  else await github.rest.issues.createComment({ ...api, issue_number: pull_number, body });
  if (!decision.automatic || !canMerge({ plan, live, files, currentBase, verification, enabled }))
    return;
  // GitHub's strict dev protection is the final atomic check if dev advances after this read.
  try {
    const result = await github.rest.pulls.merge({
      ...api,
      pull_number,
      sha: plan.head,
      merge_method: "merge",
    });
    if (!result.data.merged) throw new Error(result.data.message);
    core.info(`Merged PR #${pull_number} as ${result.data.sha}`);
  } catch (error) {
    const after = (await github.rest.pulls.get({ ...api, pull_number })).data;
    if (after.merged && after.head.sha === plan.head) {
      core.info(`Confirmed merge after interrupted response: ${after.merge_commit_sha}`);
      return;
    }
    throw error;
  }
}
