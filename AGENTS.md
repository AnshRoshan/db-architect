# Engineering changes

- Agree on an observable pass condition and a consequential rejection case before coding; use the [feature verification map](docs/VERIFICATION.md).
- Exercise the actual affected API, browser or CLI on synthetic disposable fixtures and leave a regression for recurring defects. Never send provider credentials, source data or proposed DDL to external services during routine verification.
- Before merge, an independent reviewer repeats the acceptance case on the exact revision and records the observed result and unrun checks. Label offline/import, metadata demo, real connector and deployed/browser evidence separately.
