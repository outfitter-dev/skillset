import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { RELEASE_NPM_VERSION } from "../release-packages";

type Workflow = {
  concurrency?: string;
  jobs?: Record<string, {
    environment?: string;
    if?: string;
    needs?: string | string[];
    permissions?: Record<string, string>;
    uses?: string;
    steps?: Array<{
      env?: Record<string, string>;
      id?: string;
      if?: string;
      name?: string;
      run?: string;
      uses?: string;
      with?: Record<string, unknown>;
    }>;
    with?: Record<string, unknown>;
  }>;
  on?: Record<string, unknown>;
};

const root = join(import.meta.dir, "..", "..");

async function readWorkflow(name: string): Promise<Workflow> {
  return Bun.YAML.parse(
    await readFile(join(root, ".github", "workflows", name), "utf8")
  ) as Workflow;
}

describe("generated release PR workflow contract", () => {
  test("waits for pending public package changesets before planning a stable publish", async () => {
    const workflow = await readWorkflow("release.yml");
    expect(workflow.jobs?.["publish-plan"]?.needs).toBe("version");
    expect(workflow.jobs?.["publish-plan"]?.if).toContain(
      "needs.version.outputs.has_changesets == 'false'"
    );
    const versionSteps = workflow.jobs?.version?.steps ?? [];
    expect(versionSteps.some((step) => step.run?.includes("has_changesets=$has_releases"))).toBe(true);
  });

  test("repository checks fetch the Git history required by documentation validation", async () => {
    const workflow = await readWorkflow("ci.yml");
    const steps = workflow.jobs?.check?.steps ?? [];
    const checkout = steps.find((step) => step.uses === "actions/checkout@v5");

    expect(checkout?.with?.["fetch-depth"]).toBe(0);
  });

  test("changeset coverage derives the pull request diff from git history", async () => {
    const workflow = await readWorkflow("ci.yml");
    const changeset = workflow.jobs?.changeset;
    const steps = changeset?.steps ?? [];
    const checkout = steps.find((step) => step.uses === "actions/checkout@v5");
    const check = steps.find((step) => step.name === "Check changeset coverage");

    expect(checkout?.with?.["fetch-depth"]).toBe(0);
    expect(check?.env?.BASE_SHA).toBe("${{ github.event.pull_request.base.sha }}");
    expect(check?.env?.HEAD_SHA).toBe("${{ github.event.pull_request.head.sha }}");
    expect(check?.run).toContain('git diff --name-status "$BASE_SHA...$HEAD_SHA"');
    expect(check?.run).toContain(
      'bun run changeset:check -- --changed-files "$RUNNER_TEMP/changed-files.txt"'
    );
    expect(steps.map((step) => step.run ?? "").join("\n")).not.toContain("gh api");
    expect(changeset?.permissions?.["pull-requests"]).toBeUndefined();
  });

  test("CI validates generated release heads without source Changeset checks", async () => {
    const workflow = await readWorkflow("ci.yml");
    const steps = workflow.jobs?.["skillset-ci"]?.steps ?? [];
    const detect = steps.find((step) => step.name === "Detect generated release head");
    const releaseCheck = steps.find(
      (step) => step.name === "Check generated release package"
    );
    const sourceCheck = steps.find((step) => step.name === "Run skillset check --ci");

    expect(workflow.on?.workflow_dispatch).toEqual({});
    expect(workflow.on).toHaveProperty("merge_group");
    expect(detect?.env?.PR_HEAD_REF).toBe("${{ github.event.pull_request.head.ref }}");
    expect(detect?.env?.QUEUE_HEAD_REF).toBe("${{ github.event.merge_group.head_ref }}");
    expect(detect?.run).toContain('[ "$GIT_REF" = "refs/heads/changeset-release/main" ]');
    expect(detect?.run).toContain('[ "$PR_HEAD_REF" = "changeset-release/main" ]');
    expect(detect?.run).toContain("merge_group)");
    expect(detect?.run).toContain('[ "$pr_head" = "$GH_REPO changeset-release/main" ]');
    expect(steps.indexOf(detect!)).toBeLessThan(steps.indexOf(releaseCheck!));
    expect(releaseCheck?.run).toBe("bun scripts/publish.ts check");
    expect(releaseCheck?.if).toBe("steps.release.outputs.is_release == 'true'");
    expect(sourceCheck?.if).toBe("steps.release.outputs.is_release != 'true'");
  });

  test("merge queue refs resolve to their pull request number", async () => {
    const workflow = await readWorkflow("ci.yml");
    const detect = workflow.jobs?.["skillset-ci"]?.steps?.find(
      (step) => step.name === "Detect generated release head"
    );
    const sedLine = detect?.run
      ?.split("\n")
      .find((line) => line.includes("sed -nE"));
    const pattern = sedLine?.match(/'s#(.+)#\\1#p'/)?.[1];

    expect(pattern).toBeDefined();
    const queueRef = new RegExp(pattern ?? "$^");
    expect(
      "refs/heads/gh-readonly-queue/main/pr-680-3525b361552c6c8250654ab9b5f59597b4193555".match(
        queueRef
      )?.[1]
    ).toBe("680");
    expect("refs/heads/changeset-release/main".match(queueRef)).toBeNull();
  });

  test("release automation leaves generated PR CI behind GitHub's approval gate", async () => {
    const workflow = await readWorkflow("release.yml");
    const version = workflow.jobs?.version;
    const steps = version?.steps ?? [];

    expect(version?.permissions?.actions).toBeUndefined();
    expect(
      steps.find((step) => step.name === "Trigger version PR CI")
    ).toBeUndefined();
    expect(steps.map((step) => step.run ?? "").join("\n")).not.toContain(
      "gh workflow run"
    );
  });

  test("release publication waits for five-host native evidence and exact artifact attestations", async () => {
    const workflow = await readWorkflow("release.yml");
    const native = workflow.jobs?.["native-evidence"];
    const attest = workflow.jobs?.["attest-native"];
    const attestStep = attest?.steps?.find(
      (step) =>
        step.uses === "actions/attest@1e69f48acb82d1966a394da916b4c1698aa569d6"
    );

    expect(native?.uses).toBe("./.github/workflows/native.yml");
    expect(native?.with?.["artifact-name"]).toBe(
      "skillset-native-${{ needs.publish-plan.outputs.version_commit }}"
    );
    expect(native?.with?.["source-sha"]).toBe(
      "${{ needs.publish-plan.outputs.version_commit }}"
    );
    expect(attest?.needs).toEqual([
      "publish-plan",
      "publish-policy",
      "native-evidence",
    ]);
    expect(attest?.permissions?.["id-token"]).toBe("write");
    expect(attest?.permissions?.attestations).toBe("write");
    expect(attestStep?.with?.["subject-path"]).toBe(
      "${{ runner.temp }}/release-assets/skillset-v*"
    );
    expect(
      attest?.steps?.find(
        (step) => step.name === "Verify required attestations"
      )?.run
    ).toContain("gh attestation verify");
  });

  test("both npm routes preflight the same artifacts and publish only after attestation", async () => {
    const workflow = await readWorkflow("release.yml");
    for (const name of ["publish-auto", "publish"] as const) {
      const job = workflow.jobs?.[name];
      expect(job?.needs).toContain("attest-native");
      expect(job?.permissions?.["id-token"]).toBe("write");
      expect(job?.permissions?.attestations).toBe("read");
      expect(job?.steps?.map((step) => step.run)).toContain(
        `npm install --location=global npm@${RELEASE_NPM_VERSION}`
      );
      const steps = job?.steps ?? [];
      const preflightIndex = steps.findIndex(
        (step) => step.name === "Validate coordinated release before publish"
      );
      const publishIndex = steps.findIndex(
        (step) => step.name === "Publish package set"
      );
      const preflight = steps[preflightIndex]?.run ?? "";
      const publish = steps[publishIndex]?.run ?? "";
      expect(preflightIndex).toBeGreaterThan(-1);
      expect(publishIndex).toBeGreaterThan(preflightIndex);
      expect(preflight).toContain("publish:release-check");
      expect(preflight).toContain(
        '--stage-dir "$RUNNER_TEMP/release-tarballs"'
      );
      expect(publish).toContain("--native-out-dir");
      expect(publish).toContain('--stage-dir "$RUNNER_TEMP/release-tarballs"');
    }
  });

  test("package checks and release staging build immediately before packing", async () => {
    const packageManifest = JSON.parse(
      await readFile(join(root, "package.json"), "utf8")
    ) as { scripts?: Record<string, string> };
    expect(packageManifest.scripts?.["check:pack"]?.split(" && ")).toEqual([
      "bun run build:npm",
      "bun scripts/package-metadata.ts check",
      "bun scripts/package-smoke.ts",
      "bun scripts/legend-smoke.ts",
      "bun scripts/env-smoke.ts",
    ]);

    const stagingSource = await readFile(
      join(root, "scripts", "release-tarballs.ts"),
      "utf8"
    );
    const buildIndex = stagingSource.indexOf(
      'await capture(["bun", "run", "build:npm"], options.rootPath);'
    );
    const packIndex = stagingSource.indexOf(
      "packages.push(await packOne(spec, options.rootPath, stageDir));"
    );
    expect(buildIndex).toBeGreaterThan(-1);
    expect(packIndex).toBeGreaterThan(buildIndex);
  });

  test("GitHub release recovery verifies signing, registry, attestations, and exact assets", async () => {
    const workflow = await readWorkflow("release.yml");
    const release = workflow.jobs?.["github-release"];
    const joined = (release?.steps ?? [])
      .map((step) => step.run ?? "")
      .join("\n");

    expect(release?.needs).toContain("attest-native");
    expect(release?.permissions?.attestations).toBe("read");
    expect(joined).toContain("release:signing-check");
    expect(joined).toContain("publish:registry-check:published");
    expect(joined).toContain("gh attestation verify");
    expect(joined).toContain("release:assets");
    expect(joined).toContain(
      "gh release view \"$tag\" --json assets --jq '.assets | length'"
    );
  });

  test("next prereleases run in their own concurrency group and never reach latest", async () => {
    const workflow = await readWorkflow("release.yml");
    const jobs = workflow.jobs ?? {};

    expect(workflow.concurrency).toBe(
      "${{ github.workflow }}-${{ github.ref }}${{ inputs.channel == 'next' && '-next' || '' }}"
    );
    expect(jobs.version?.if).toContain("inputs.channel != 'next'");
    expect(jobs["next-dispatch"]).toBeUndefined();
    const dispatcher = await readWorkflow("release-next-dispatch.yml");
    const dispatch = dispatcher.jobs?.dispatch;
    expect(dispatcher.concurrency).toBeUndefined();
    expect(dispatch?.permissions).toEqual({ actions: "write" });
    expect(dispatch?.steps?.[0]?.run).toBe(
      "gh workflow run release.yml --ref main -f channel=next"
    );
    expect(jobs["next-plan"]?.if).toContain("refs/heads/main");
    expect(jobs["next-plan"]?.if).toContain("inputs.channel == 'next'");
    expect(
      jobs["next-plan"]?.steps?.map((step) => step.run).join("\n")
    ).toContain("release:signing-check");
    expect(jobs["next-native"]?.with?.["next-version"]).toBe(
      "${{ needs.next-plan.outputs.version }}"
    );

    const publish = jobs["next-publish"];
    const steps = publish?.steps ?? [];
    const applyIndex = steps.findIndex(
      (step) => step.name === "Apply next prerelease version"
    );
    const preflightIndex = steps.findIndex(
      (step) => step.name === "Validate coordinated release before publish"
    );
    const tagGuardIndex = steps.findIndex(
      (step) => step.name === "Refuse anything but the next dist-tag"
    );
    const publishIndex = steps.findIndex(
      (step) => step.name === "Publish package set"
    );
    expect(publish?.environment).toBe("npm-next");
    expect(publish?.needs).toEqual(["next-plan", "next-attest"]);
    expect(publish?.permissions?.["id-token"]).toBe("write");
    expect(applyIndex).toBeGreaterThan(-1);
    expect(preflightIndex).toBeGreaterThan(applyIndex);
    expect(tagGuardIndex).toBeGreaterThan(preflightIndex);
    expect(publishIndex).toBeGreaterThan(tagGuardIndex);
    expect(steps[preflightIndex]?.run).toContain("publish:release-check");
    expect(steps[tagGuardIndex]?.run).toContain('[ "$tag" != "next" ]');

    for (const [name, job] of Object.entries(jobs)) {
      if (!name.startsWith("next-")) continue;
      expect(job.environment ?? "npm-next").toBe("npm-next");
      expect(name === "next-tag" || job.permissions?.contents !== "write").toBe(true);
    }
    expect(jobs.homebrew?.needs).not.toContain("next-publish");
    expect(jobs["github-release"]?.needs).not.toContain("next-publish");
  });

  test("the next publish and tag require positive freshness and registry outputs", async () => {
    const { jobs } = await readWorkflow("release.yml");
    const steps = jobs?.["next-publish"]?.steps ?? [];
    const sourceGuardIndex = steps.findIndex((step) => step.id === "source");
    expect(sourceGuardIndex).toBeGreaterThan(-1);
    expect(steps[sourceGuardIndex]?.run).toBe(
      'bun scripts/next-release.ts guard --source-sha "$SOURCE_SHA"'
    );
    expect(steps[sourceGuardIndex + 1]?.id).toBe("publish");
    expect(steps[sourceGuardIndex + 1]?.if).toBe(
      "steps.source.outputs.should_publish == 'true'"
    );
    expect(jobs?.["next-tag"]?.if).toBe(
      "needs.next-publish.outputs.registry_complete == 'true'"
    );
  });
});
