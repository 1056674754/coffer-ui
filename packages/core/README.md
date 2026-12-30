# @coffer-ui/core

Shared foundation for all Coffer UI packages:

- **Design tokens** — `src/tokens.css` (`--cf-*` variables mirroring the Coffer dark shell).
- **Host adapter contracts** — `src/adapters.ts` (`DocsHost`, `SheetHost`, `SlidesHost`, `BitableCollabConfig`, `CreateHost`, …).

UI packages never call `fetch()` directly; the host injects an adapter.

```ts
import "@coffer-ui/core/tokens.css";
```
