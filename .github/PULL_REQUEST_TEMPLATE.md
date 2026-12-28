## What this changes

<!-- One or two sentences. What is different after this PR? -->

## Why and scope

<!-- Link the agreed feature milestone or bug. Use Closes #123 only when this fulfills the full issue and its acceptance criteria; otherwise use Refs #123. Note remaining work, dependencies and what is out of scope. -->

## How it was verified

<!-- Tick checks actually run; include the tested SHA, exact commands/results, and explain unrun or inapplicable checks. Link the verification map row (docs/VERIFICATION.md), state a concrete pass and rejection case, and use synthetic fixtures. For repeat defects show failing-before/passing-after; for performance use comparable measurements. The reviewer should independently reproduce the affected public surface on this revision. -->

- [ ] Targeted acceptance/regression tests for the linked issue
- [ ] `bun run lint`
- [ ] `bun run typecheck`
- [ ] `bun run test`
- [ ] `bun run build`
- [ ] Manual check in the browser (describe what you clicked)

## Notes for the reviewer

<!-- What needs a second look? For engine support, distinguish offline import, live capture and migration generation; state the tested and unsupported capabilities. For evidence changes, distinguish captured/measured facts, inference and limitations. Explain compatibility/migration impact and any authorization, tenant or capture-scoping changes, including negative tests. -->

- [ ] This changes rule output, migrations or generated DDL (add the rule id or a synthetic before/after snippet)
- [ ] This touches authentication, credentials, tenant scope or the SSRF guard
- [ ] This touches the canonical schema model, an adapter or an existing contract
- [ ] This changes an evidence level, inference boundary, provider/data access or review-only behavior
- [ ] Documentation and support/capability limits are updated where relevant

## Privacy and responsible disclosure

- [ ] Public descriptions, fixtures, screenshots and logs contain no customer or live source data, credentials, connection strings, sensitive query plans, or private identifiers.
- [ ] Existing read-only, explicit consent and tenant/capture boundaries are preserved; any proposed change is called out for review.

<!-- If this reveals a suspected vulnerability, do not disclose details publicly. Use https://github.com/AnshRoshan/db-architect/security/advisories/new. -->
