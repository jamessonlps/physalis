## Summary

<!-- What changed and why? Link the issue. -->

## Impact

- **Security and privacy:** <!-- Authentication, agent permissions, "Local only" spaces, encryption, uploads, or "None". -->
- **Database:** <!-- New migration, or "None". -->
- **Generated files:** <!-- OpenAPI, dashboards, app icons, environment example, or "None". -->
- **Visual differences:** <!-- Stories reviewed, if packages/ui changed. -->

## Checklist

- [ ] One logical change; an issue was opened first if it is large.
- [ ] Code and messages are in English; interface texts are in `packages/i18n`, in both languages.
- [ ] No `as` casts (except `as const`), `@ts-ignore`, `eslint-disable` or coverage-ignore comments.
- [ ] Existing `[area:slug]` test ids are kept; new dependencies use exact versions.
- [ ] No applied SQL migration was edited.
- [ ] `pnpm run check` passes.
- [ ] `pnpm run test:int:coverage` passes (backend, database or queue changes).
- [ ] `pnpm --filter @physalis/web run e2e` passes (web flows).
- [ ] `pnpm run visual:base` and `pnpm run visual:diff` reviewed (`packages/ui` changes).
- [ ] Documentation updated if behavior changed.
