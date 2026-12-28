# Packaged Brain embeddings

Brain 2.0 search uses one local model, `Xenova/paraphrase-multilingual-MiniLM-L12-v2`, 384 dimensions, through `@xenova/transformers`. No embedding API is called. `env.allowRemoteModels` stays false.

## Where the model lives

Resolution order:

1. `FORGEORBIT_EMBEDDING_MODEL_ROOT`, when set. A missing pin does not fall through to another cache.
2. `Contents/Resources/app/models` next to the packaged Bun executable.
3. `<data dir>/models`, when a profile already has a copy.
4. The development tree `node_modules/@xenova/transformers/.cache`.
5. `~/.cache/forgeorbit-models`, then `~/.cache/xenova`.

A directory counts only when it contains `onnx/model_quantized.onnx` and `tokenizer.json` for that model. `scripts/prepare-brain-model.ts` stages the model and the ONNX runtime closure under gitignored `vendor/` before `electrobun build`. The package verify step refuses a bundle that lacks the quantized model or the darwin arm64 ONNX binding.

## What the status is allowed to say

The engine is `transformers-local` only when the model files are present or the extractor has loaded. The reported model name is then the MiniLM id. A test double reports `test-mock`.

If the model cannot be loaded, the engine is `lexical-fallback`, `enabled` is false, and the model name is `none`. A semantic-only query returns no rows and `mode: "semantic-unavailable"`. The page offers lexical and hybrid search. Hybrid search can still match words and reports `lexical` when no vector was produced.

Every mode checks registered scope and committed Markdown against the index, including after asynchronous vector generation. Coverage counts distinct readable active memories with vectors matching the current revision, content hash, model and dimension. Archived and historical vectors do not contribute. An empty collection has zero indexed and zero active memories.

Apple NaturalLanguage embeddings are not a substitute. Their vectors are a different width and are not this multilingual model.

Vectors live in the Brain SQLite index. A restart keeps them. After a profile restore, use Rebuild to recreate missing vectors from the local model. The model itself is outside the profile backup.

## Owner review and interrupted writes

Candidate approval accepts an omitted body or an empty JSON object for unchanged text. An edit may supply a title, kind and content. The final document follows the normal memory rules, including nonempty content up to 100,000 UTF-8 bytes and a serialized request up to 200,000 bytes. Validation failure leaves the draft open and the candidate pending.

Migration 158 records the reviewed fields and one publication identity together with the approval in the application database. The Brain index uses that identity to complete an interrupted write on reopen. Repeating an approval with different edits returns a conflict. A pending or rejected legacy candidate with a matching stray extraction is quarantined. Its Markdown and index row remain available for recovery and excluded from search and normal snapshots. A contradictory old rejection reason is preserved in the historical column.

An edit or archive reserves the index writer and checks the expected revision before replacing Markdown. A private undo record retains the previous bytes until the index commits. Reopen restores only a known interrupted replacement. For older interruptions with a proven current revision copy and a valid immediate successor, the successor is saved locally under `brain/revisions/<id>/interrupted-<digest>.md` before restoring the committed revision. Keep this recovery copy separately when moving a profile. Unrecognized mismatches stay in place and are excluded from retrieval.
