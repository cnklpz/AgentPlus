# Model attribution: third-party notice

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
app never downloads a bank and never contacts ModelTrace.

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
