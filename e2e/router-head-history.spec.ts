import { Database } from "bun:sqlite";
import { join } from "node:path";
import { expect, test } from "./fixtures";
import { gotoApp } from "./helpers";
import type { CandidateEvaluation } from "../src/shared/router-v2/types";

test.use({ viewport: { width: 1440, height: 960 } });

for (const locale of ["en", "ru"] as const) {
  test("Head history separates unverified, unevaluated and evaluated plans " + locale, async ({ page, request, freshBackend: backend }, info) => {
    const headers = { authorization: "Bearer " + backend.apiToken };
    expect((await request.put(backend.apiBase + "/preferences/locale", { headers, data: { value: locale } })).ok()).toBeTruthy();
    const preview = await request.post(backend.apiBase + "/api/router-v2/evaluate", {
      headers, data: { requirements: { taskId: "current", projectId: "global", role: "developer" } },
    });
    expect(preview.ok()).toBeTruthy();
    const current: CandidateEvaluation = (await preview.json()).all[0];
    expect(current.scores.latency.evidence).toBe("unknown");

    // Replay the signature of a pre-fix Head row alongside two current shapes.
    const legacy = {
      readiness: "verified-ready", selectionReasons: ["Head of PM proposed specialist execution plan"],
      scores: { totalScore: 82, history: { runCount: 0 }, latency: { detail: "Verified latency" }, quality: { detail: "Head proposal execution" } },
    };
    const db = new Database(join(backend.dataDir, "agetor.sqlite"));
    try {
      const insert = db.query(`INSERT INTO router_v2_decisions
        (id,project_path,task_id,role,policy_preset,quota_policy,autonomy_mode,selected_harness_id,selected_model_id,
         selected_mode,decision_type,evaluation_json,authority,created_at,updated_at)
        VALUES (?,'global',?,'developer','balanced','permissive','supervised',?,?,?,'automatic',?,'recommendation',?,?)`);
      insert.run("legacy", "legacy", "claude-code", "unreliable-model", "auto", JSON.stringify(legacy), 1, 1);
      insert.run("pending", "pending", "claude-code", "opus-5.5", "ask", "null", 2, 2);
      insert.run("current", "current", current.harnessId, current.modelId, current.mode, JSON.stringify(current), 3, 3);
      const read = await request.get(backend.apiBase + "/api/router-v2/history", { headers });
      expect((await read.json()).history).toMatchObject([
        { evaluationStatus: "evaluated", selectedModelId: current.modelId },
        { evaluationStatus: "unevaluated", evaluation: null },
        { evaluationStatus: "legacy-unverified", evaluation: null },
      ]);
      await gotoApp(page, backend.bootBase, { newTaskPinned: false });
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      await page.getByTestId("open-settings").click();
      await page.getByTestId("settings-nav-providers").click();
      await page.getByTestId("providers-advanced-accounts").locator("summary").first().click();
      const history = page.getByTestId("router-history-table");
      const rows = history.locator("tbody tr");
      await expect(rows).toHaveCount(3);
      await expect(rows.nth(0)).toContainText(current.harnessId + " / " + current.modelId);
      await expect(rows.nth(0).getByRole("cell").nth(4)).toHaveText(locale === "en" ? "Automatic" : "Автоматически");
      await expect(rows.nth(1)).toContainText("claude-code / opus-5.5");
      await expect(rows.nth(1)).toContainText(locale === "en" ? "Proposal · no matching evaluation" : "Предложение · нет подходящей оценки");
      await expect(rows.nth(2)).toContainText(locale === "en" ? "Earlier plan · model and scores unverified" : "Старый план · модель и оценки не подтверждены");
      await expect(history).not.toContainText("unreliable-model");
      for (const row of await rows.all()) await expect(row.getByRole("cell").last()).toHaveText("—");
      await history.screenshot({ path: info.outputPath("router-head-history-" + locale + ".png") });
      expect(db.query("SELECT COUNT(*) n FROM runs").get()).toEqual({ n: 0 });
      expect(db.query("SELECT evaluation_json FROM router_v2_decisions WHERE id='legacy'").get()).toEqual({ evaluation_json: JSON.stringify(legacy) });
    } finally { db.close(); }
  });
}
