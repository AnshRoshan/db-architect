# DB Architect — product information

This repository document describes the reviewed source and intended responsible use; it is not a signed agreement, an approved deployment-specific privacy notice, or a compliance certification. Product features and processing depend on the exact build and operator configuration.

## About

DB Architect is a self-hosted architecture capture and change-review workbench. Capture and import metadata, represent datastore relations, inspect findings, and create reviewable plans. It is not an executor or general BI tool.

## Privacy and data handling

Application workspaces may retain accounts, connection metadata and encrypted saved credentials, captures, diagrams, findings, imports, reports and review plans in an application database. Source metadata and schema names can themselves be sensitive. The documented workflow avoids routine source rows, while explicitly consent-gated bounded read-only preview/count capability and selected assistant provider explanations are separate boundaries. Treat any provider context, exports, source credentials and application backups as sensitive. Operators must verify actual provider context and retention, revocation and erasure behavior; application DB roles and access checks do not guarantee all future integrations.

## Cookies and browser storage

The documented auth uses HTTP-only session cookies and hashed tokens. Inventory exact session lifetime, browser storage, hosting logs and third-party endpoints for each deployment; synthetic demo is local only.

## Terms and responsible use (draft guidance)

Only capture and review authorized databases; use dedicated least-privilege connections. Independently review proposed migrations, data transformations, architecture advice, evidence freshness and capacity before any execution outside the tool. Do not expose customer structure in public examples. These use precautions do not alter MIT terms.

## Software licensing and notices

Existing [MIT license](LICENSE) governs applicable project source. Keep notices for third-party software, fonts, data and your own database contents; verify artifacts before distributing.

## Security

Read [SECURITY.md](SECURITY.md) and [SUPPORT.md](SUPPORT.md). Read-only source operations, masked consent-gated previews, encrypted connection credentials and request admission are implementation controls, not a substitute for TLS, key protection, access review and tested backup/restore.

## Accessibility

Verify real keyboard/focus paths for captures, catalog/diagram navigation, export dialogs, and readable graph alternatives on actual target browsers. Existing smoke/component checks are not WCAG certification.

## Help, support and contact

Use [SUPPORT.md](SUPPORT.md) for usage questions, synthetic issue reproductions and private vulnerability reporting. Deployment operators must supply their actual privacy/account/retention contact; never submit live schema, row, plan or credential examples publicly.

## Before real-user collection or distribution

For the exact installation, record the responsible operator and publisher, approved contact and request/escalation process, audience and jurisdiction, itemized data and purpose, access and transfers, applicable lawful basis and notices, retention and backup/deletion processes, approved third-party notices and project distribution terms as applicable. Verify actual behavior and obtain suitable legal review before publishing binding terms or collecting personal data. If no live service exists, do not invent one.

References: [GitHub repository licensing guidance](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/licensing-a-repository), [Open Source Definition](https://opensource.org/osd), and [India's DPDP Rules 2025 official Gazette (staged commencement; check applicability)](https://www.meity.gov.in/static/uploads/2025/11/53450e6e5dc0bfa85ebd78686cadad39.pdf).
