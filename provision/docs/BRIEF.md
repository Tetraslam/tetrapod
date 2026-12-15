# brief

## the product
`doc.tetraslam.world` is a read-only document reader and margin-commenting companion for Zipline (`i.tetraslam.world`). shresht and ruby write or upload markdown and text notes, optionally lock them with a Zipline password, share the link, highlight passages, and leave comments in the margin without editing the source document.

## the feeling
calm, literary, effortless. it should feel like handing a printed draft across a desk with a pencil in the margin, not opening an enterprise doc editor.

## direction
**tufte data-ink** blended with **braun functionalism**.
- the reading column owns the page; margin notes sit directly beside the passage they reference with zero chrome competing for attention.
- controls (save, copy link, lock, new doc) stay quiet, plainly labeled, and predictable so a non-technical reader never has to guess where anything lives.

references picked and principle taken from each:
1. **tufte-css / Beautiful Evidence**: generous prose measure (`68ch`), side-by-side marginalia aligned to the exact line of reference, clean collapse into an on-demand drawer on narrow screens.
2. **gwern.net**: reading typography that respects long-form prose (Source Serif 4, clear heading hierarchy, quiet metadata) without burying the text under nav bars.
3. **Dieter Rams / Braun**: restrained neutral surfaces, one purposeful signal color for active state, plain labels instead of cryptic icon-only toolbars.

## identity
- **palette**: crisp archival paper (`#faf9f5` page, `#ffffff` elevated cards, `#f2efe9` quiet inset surfaces), deep charcoal ink (`#1a1917`, `#5c5852` muted, `#e4dfd6` hairlines), resting highlight in soft highlighter amber (`rgba(245, 197, 66, 0.30)`), active/focused accent in warm burnt sienna (`#b45309` / `#9a3412` on hover) meaning "selected passage or primary action". full dark mode via `prefers-color-scheme: dark` (`#151412` surface, `#ebe7df` ink, warm amber tint).
- **type**: Source Serif 4 (`@fontsource-variable/source-serif-4`) for markdown reading prose; Inter (`@fontsource-variable/inter`) for UI controls, margin comments, and home library; Commit Mono (`@fontsource/commit-mono`) for code blocks, plain-text documents, and filenames.
- **shape**: subtle 6px radius on cards and inputs, 1px hairlines, generous breathing room around the prose column, compact margin cards.
- **texture and shaders**: none; flat crisp paper surfaces keep long reading sessions restful and fast.
- **motion**: 160ms `cubic-bezier(0.2, 0, 0, 1)` for margin card repositioning, selection pill appearance, and drawer slide. respects `prefers-reduced-motion`.
- **voice**: `discord` (lowercase, plain, warm, zero brand copy or tutorial fluff; exact and clear on password/error states).

## hierarchy
- **home (`/`)**: top bar (`docs`, `+ new doc`, account), quick paste-a-link bar, then `saved` / `recent` / `my docs` tabs. opening or creating a doc is always one click away.
- **document (`/<name>`)**: first, the document itself in its full reading column; second, margin comment cards aligned to their highlights; third, quiet top bar actions (`save`, `copy link`, `copy comments`, lock/raw).
- **password gate**: centered lock card with filename, single password field, and clear feedback on wrong password or rate limit. nothing else leaks.

## not parc
closest existing project: `parc` (warm paper tones). three concrete differences:
1. flat archival reading surface with zero shaders or dither fields — long-form reading stays visually still.
2. literary serif reading column (Source Serif 4) paired with a live-positioned margin rail instead of a chat/feed stream.
3. burnt-sienna/highlighter-amber ink palette instead of parc's ember accent, with full `prefers-color-scheme: dark` support.
