# Model attribution: third-party notice

The attribution test scores against two fingerprint banks: ModelTrace's, built in, and
Dubias's, downloaded from GitHub when the user asks (see "Dubias" below). `engines.ts` puts
both behind one interface; each writes its own challenges, since a bank is only valid for the
prompts it was enrolled with.

## ModelTrace

The attribution test scores answers with the code of [ModelTrace](https://github.com/xqy2006/ModelTrace)
by xqy2006, used under the MIT License (full text in `LICENSE-ModelTrace.txt`, also shown in the
attribution dialog under "Source and license").

Pinned commit: `09a0ae5009d943aa6cb5dd3c914b83b7e70826ac` (the "Absolute-Dominance v6" bank)

| File here | Upstream file | Upstream blob SHA-256 (LF) |
|---|---|---|
| `unified_bank.json` (verbatim copy) | `data/unified_bank.json` | `77e3a4b469ffdd8de4a546cc790cf71b72caf6e3de777ccb82e2ce9d39b697f7` |
| `fingerprint-core.js` (verbatim copy) | `static/fingerprint-core.js` | `41d2db86d6a9cf6b1e8a4b6e57bf334279babcd2cecfd9c4800fe3e7a8bf72f8` |
| `LICENSE-ModelTrace.txt` (verbatim copy) | `LICENSE` | `238afb57e498990742f84b9ce6167b4e256ac06104a9938ce953bc41c14bea51` |
| `challenge.ts` (TypeScript port) | `static/challenge-browser.js` | `5d24f43c68f0f206d10b1bbdadd8b4903e600ba121bbc15f93f35cd0663425a2` |

`bank.test.ts` and `core.test.ts` check the copied bank and core against the hashes above; the
app never downloads ModelTrace's bank and never contacts ModelTrace.

The scoring core is used as is, not ported: v6 is a large numeric model (sequence features,
per-view scores, an unknown-source class and an accept/reject rule), and a copy keeps it
bit-exact. `fingerprint-core.d.ts` declares what AgentPlus calls. `core.ts` wraps it: it applies
the reference's minimum answer length (`max(80, ceil(0.55 × requested))`) to raise a stable
`noValidOutputs` error instead of the core's Chinese message, scores at the default operating
point, and returns camelCase fields with reject reasons as codes instead of Chinese text.

`challenge.ts` ports the prompt generator: the same pieces, and the same random draws in the
same order, with an injectable random source.

`fixtures/reference.json` holds fixed answers with the results the original JavaScript computed
for them. Regenerate it from a ModelTrace checkout at the pinned commit with:

```sh
node scripts/attribution-fixtures.mjs <path to ModelTrace>
```

To move to a newer bank: copy the new `data/unified_bank.json` and `static/fingerprint-core.js`,
update the commit and hashes here, in `bank.ts` (`BANK_SOURCE`) and in `core.test.ts`
(`CORE_SHA256`), check `fingerprint-core.d.ts` and `challenge.ts` against the new upstream
sources, regenerate the fixture, and review `ALIASES` in `bank.ts`.

## Dubias

[Dubias](https://github.com/Ikaleio/dubias) (formerly lm-detector) by Ikaleio, under the MIT
License (`dubias/LICENSE-dubias.txt`; the notice names xqy2006 as copyright holder), adds models
within days of their release. Its code is copied verbatim into `dubias/`, from commit
`99c77bca4a9e07c9d17b9f3e44fd0c274e3356b7` (`DUBIAS_SOURCE` in `dubias.ts`):

| File here | Upstream file | Git blob id |
|---|---|---|
| `dubias/shared-detector.ts` | `shared/shared-detector.ts` | `33236f3df6ff517b5944f1adcc2c94824271e9ab` |
| `dubias/positional.ts` | `shared/positional.ts` | `5b548a8e95ab143638ba1e872fb10b599cabc99f` |
| `dubias/rerank.ts` | `shared/rerank.ts` | `8381324db9770d5209af113a07c8ee3349e9d5e0` |
| `dubias/rerank-wasm.ts` | `shared/rerank-wasm.ts` | `029dd2f8f38c1456d2b7fec6d2770f878e82ed7b` |
| `dubias/detector-codec.ts` | `shared/detector-codec.ts` | `1f112f3b0ef949ee7e76d979439af72e9960a074` |
| `dubias/fingerprint-core.js` | `shared/fingerprint-core.js` | `14165081d6fb4f6bfffff82351601e2408298527` |
| `dubias/challenge-browser.js` | `shared/challenge-browser.js` | `1057a1aa57711b8163c31d37a7c7374d1d7df745` |
| `dubias/LICENSE-dubias.txt` | `LICENSE` | `ce5be481b5259e4df7a182d6df0b2f21661f21a6` |

`dubias/types.ts` is a trimmed copy of `shared/types.ts` (only the types the files above import);
the `.d.ts` files are ours. `dubias-score.ts` calls the copied code the way Dubias's SDK
(`sdk/ts/src/analysis.ts`) does in its default relaxed mode, and maps its result to stable
fields (`verdict` instead of the Chinese labels).

The data is not in the app. "Download from GitHub" in the dialog has the backend
(`src-tauri/src/attribution_bank.rs`) take the newest commit of `main`, check that the scoring
files there still have the blob ids above (otherwise the data may need code this build lacks,
and the download is refused), then fetch `data/unified_bank.json` and `data/shared_detector.bin`
of that commit from `raw.githubusercontent.com`, check each against its blob id, check the
detector belongs to the bank, and keep the detector and the part of the bank scoring reads
under `~/.agentplus/attribution/dubias/`. Answers are scored on this computer; nothing is sent
to Dubias.

`dubias.test.ts` checks the copied files against the blob ids, and that the backend lists the
same ones. `fixtures/dubias-reference.json` holds reference answers from Dubias's data with
the results the original code computed for them; with a downloaded bank of the same build the
test checks the wrapper against them:

```sh
bun scripts/dubias-fixtures.ts <path to a Dubias checkout at the commit above>
DUBIAS_DATA=<checkout>/data bun run test dubias
```

To move to newer Dubias code: copy the files above from the new commit, update the commit
(here, `DUBIAS_SOURCE`) and the blob ids (here, `SCORING_FILES` in `attribution_bank.rs`,
`COPIED` in `dubias.test.ts`), check `types.ts`, the `.d.ts` files and `dubias-score.ts` against
the new sources (and the SDK's `analysis.ts`), regenerate the fixture, and review
`DUBIAS_ALIASES` in `dubias.ts`.
