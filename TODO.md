# TODO

## Til en senere release

- [ ] Vis versionsnummeret med lille tekst under logoet, så det er synligt uden at åbne Settings.
  Logoet står i topbjælken (`.brand` i `src/App.tsx`). Brug `displayVersion` fra `src/core/version.ts`,
  så teksten følger versionen i `package.json`. Kontrollér, at topbjælken stadig er én linje
  (`tests/e2e/topbar.spec.ts`).
