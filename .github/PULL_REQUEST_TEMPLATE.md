## Summary

<!-- Describe what changed and why. -->

## Type of Change

- [ ] `feat`: New feature
- [ ] `fix`: Bug fix
- [ ] `refactor` / `perf`: Code improvement without breaking behavior
- [ ] `docs`: Documentation only
- [ ] `build` / `ci` / `chore`: Tooling, workflows, or maintenance

## Verification

- [ ] `mise exec -- evin run check` (`tsc -b` + `web-ext lint`)
- [ ] `mise exec -- evin run test`
- [ ] `mise exec -- evin run package` (if extension packaging or assets changed)
- [ ] Verified in Firefox (`about:debugging` or `npm --workspace=@unfoxy/extension run smoke:firefox`) when changing UI, sniffing, or WASM runtime behavior

## Notes

- PR titles must follow Conventional Commits (`<type>(<scope>): <description>`) per `.evin/policy.json`.
- Do not commit browser capture files (`.har`, `.pcap`, `.netlog`, etc.).
