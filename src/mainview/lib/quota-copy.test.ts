import { describe, expect, test } from "bun:test";
import { translate } from "@/i18n/core";
import { localizeQuotaCopy } from "./quota-copy";

describe("localizeQuotaCopy", () => {
  test("the known pool note is localized and unknown copy is kept", () => {
    expect(translate("ru", "usage.quotaNote.pool")).toContain("Изменение пула");
    expect(translate("en", "usage.quotaNote.pool")).toContain("pool delta");
    expect(localizeQuotaCopy("custom owner note")).toBe("custom owner note");
  });
});
