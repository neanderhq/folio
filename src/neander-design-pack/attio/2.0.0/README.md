# Data Workspace Framework 2.0.0

This reference pilot composes the project-owned shadcn 1.0.0 foundation. The
1.1.0 release remains available for legacy projects and is never auto-upgraded.

Install the foundation first. Import the installed versioned `AttioFramework`
from `src/neander-design-pack/attio/2.0.0/AttioFramework`. It imports its scoped
layout styles and token bridge. For Vite/FastAPI, this versioned folder is at the
project root, outside `frontend/src`; use the corresponding relative import.
`@/components/ui/*` resolves to the project's existing shared components in all
supported profiles. Dependencies, global token CSS, Inter and Lucide come from
the foundation. No shadcn CLI is invoked and no pack palette is installed.

The exported `AttioFrameworkModel`, `AttioFrameworkActions`, collection, kanban,
record page and optional editor APIs retain their 1.1.0 behavior. Customer code
owns authoritative data, permissions and persistence. Return success only after
the requested operation commits; false/rejection keeps drafts and reports errors.
The new `AttioRadioGroup` replaces the unused standalone preview radio wrapper.

Start with only the customer-requested collections and actions. Optional Home,
tasks, notes, editors, assistant and custom pages stay absent unless supplied in
the model. Preview demos and records are excluded from application delivery.

Read the staged SKILL.md for composition. Preserve customized project controls,
global CSS and installed pack copies on later edits; use staged canonical source
for explicit scoped repair. The root `.dark` and project tokens control both
framework content and portaled overlays. Do not import these styles into Neander.
