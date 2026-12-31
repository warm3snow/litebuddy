## Summary

What changed and why.

## User-visible effect

Before / after behaviour, or "no user-visible change".

## Verification

- [ ] `bun run typecheck`
- [ ] `bun run test:daemon`
- [ ] `bun run test:app`
- [ ] `bun run test:e2e` (for UI/daemon behaviour changes)
- [ ] `bun run check:versions` (when versions/docs changed)
- [ ] Real app window checked on macOS (for UI changes)

## Notes

Docs updated? Policy/approval/update-verification changes? Breaking protocol changes (bump `PROTOCOL_VERSION`)?
