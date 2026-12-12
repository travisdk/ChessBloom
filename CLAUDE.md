# CLAUDE.md

## Test strategy

Run the smallest level that covers the change. Do not run the full suite after every small change.

### Where the tests live

All tests are under `tests/`:

- `tests/unit/`: the unit tests, run by Vitest. Files are `*.test.ts`. Their helpers and mocks (`helpers.ts`, `mocks.ts`, `mockEngine.ts`, `mockExplorer.ts`, `nodeDriver.ts`, `engineHelpers.ts` and so on) are here too.
- `tests/e2e/`: the end-to-end tests, run by Playwright in Chromium and WebKit. Files are `*.spec.ts`. Their helpers (`helpers.ts` with `mockNetwork`) are here. The e2e tests may import from `tests/unit/` (for example `mockExplorer.ts`), never the other way round.
- `tests/fixtures/`: data used by both kinds (PGN text, master-games JSON). Data used by only one kind lives with that kind.

`.test.ts` is Vitest and `.spec.ts` is Playwright. Put a new test in the folder of its kind, and name it by the same rule. Vitest only reads `tests/unit/`, Playwright only reads `tests/e2e/` (`testDir` in `playwright.config.ts`).

| Change | Run |
| --- | --- |
| Visual only (CSS, colours, piece sets, icons, images, spacing, texts that do not change behaviour) | `pnpm test:visual <screen>...` (typecheck + screenshots of the named screens only). No unit or Playwright tests. |
| Behaviour, while working | `pnpm test:changed` (typecheck + `vitest related` on the changed files) |
| Before each commit with behaviour changes | `pnpm test:commit` (typecheck + the full unit suite), plus the Playwright tests that cover the screens changed, by file or with `-g` |
| End of a larger task, or when Rust code, Cargo files or the Tauri config changed | `pnpm test:full` (typecheck, lint, all unit tests, all e2e tests, Linux Tauri build) |

Rules:

- Screenshots in `docs/screenshots` only when the UI changed, and only of the affected screens.
- Never skip, disable or weaken a failing test. If a test is slow, mention it in the report instead.
- A test that is slow or flaky is fixed at its cause (fixed waits, slow setup, the real engine where a mock is enough), not removed.
- The desktop app runs in WebKitGTK on Linux, not in Chromium. Tests that touch files, streams or other browser APIs (file pickers, `Blob`, `ReadableStream`, `DecompressionStream`, `TextDecoder`, clipboard, drag and drop) must also run in Playwright's WebKit project: `pnpm exec playwright test --project=webkit <file>`. Add the spec (in `tests/e2e/`) to the `testMatch` of the `webkit` project in `playwright.config.ts`. Green Chromium tests alone do not show that such a feature works in the app. To check the real engine or the real window, use `scripts/real-app/`: it drives the real Tauri app and WebKitGTK under X11, with the native file dialog. Use it when something depends on WebKitGTK or on native dialogs. It is not part of the ordinary test runs, `pnpm test:*` or CI, and needs `xdotool` and ImageMagick (see its README).

## Licens og andres kode

ChessBloom er AGPL-3.0-only. Derfor:

- Læs, klon eller port aldrig kildekode fra andre projekter for at genskabe deres funktionalitet. Brug kun offentligt dokumenterede formater og API'er og biblioteker, der står i package.json.
- Tilføj aldrig understøttelse af nye filformater, nye eksterne tjenester eller nye afhængigheder, som opgaven ikke udtrykkeligt beder om. Spørg først, og beskriv licensen.
- Nye afhængigheder skal have en licens, der er forenelig med AGPL-3.0. GPL-2.0 uden "eller senere" er ikke forenelig.
