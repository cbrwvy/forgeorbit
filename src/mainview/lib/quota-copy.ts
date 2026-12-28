import { t, type TranslationKey } from "@/i18n/core";

/** Server quota copy is stored in English. Map the known sentences onto
 *  localized strings; anything else stays as the server wrote it. */
const QUOTA_COPY: Record<string, TranslationKey> = {
  "A pool delta is not assigned to whichever task ran between readings. Configured limits are not verified capacity. Owner-reported readings stay Owner-reported.": "usage.quotaNote.pool",
  "Provider receipts exceed the observed pool change. The difference is not assigned.": "usage.quotaNote.conflict",
  "Per-task subscription quota consumption: Unknown. The pool change is unattributed.": "usage.quotaNote.unattributed",
  "Only an explicit provider receipt is attributed. The remainder stays on the pool.": "usage.quotaNote.receipt",
};

export function localizeQuotaCopy(text: string): string {
  const key = QUOTA_COPY[text];
  return key ? t(key) : text;
}
