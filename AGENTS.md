<!-- BEGIN:nextjs-agent-rules -->
# Next.js 16
Breaking changes from prior versions: read `node_modules/next/dist/docs/` before writing Next.js code and heed deprecation notices.
<!-- END:nextjs-agent-rules -->

## Commands
- `npm run dev` · `AI_PROVIDER=mock npm run build` (defaults to `mock` when no key is set)
- `npm run lint` · `npm run typecheck` · `npm run check:deadcode` · `npx astryx doctor --built .` · `npx astryx doctor --built .next`
- `npm test` (opt-in live Gemini test: `VOXELLE_LIVE=1 node --test tests/live.test.ts`)
- `npm run test:browser` (runs against production build; perf diagnostic: `VOXELLE_PROFILE=1 npx playwright test performance`)

## Gotchas
- `src/astryx-themes.ts` and `src/themes/voxelle/voxelle.*` are generated — edit `src/themes/voxelle/voxelleTheme.ts` and run `npx astryx theme build src/themes/voxelle/voxelleTheme.ts`.
- Keep `<!-- ASTRYX:START -->` / `<!-- ASTRYX:END -->` markers below so `npx astryx doctor` passes.

<!-- ASTRYX:START -->
Astryx CLI: run every command as `npx astryx <cmd>`.
- New pages: `astryx build "<idea>"` → `astryx template <name> <path>` (keep its frame, gap, padding; check `astryx docs layout` before editing the frame) → `astryx template <Block>` / `astryx component <Name>` before using a component. Existing pages: add blocks/components inside existing sections.
- Judgment rules: render dense data as rows (`Table`, `List`/`ListItem`), not card-wrapped lists; use `Badge` for counts only; prefer component props before token-backed Tailwind utilities; customize palettes in `voxelleTheme.ts` or via `astryx theme add <slug>` (`theme eject` only forks source). Run `npx astryx doctor --built .` and `.next` before finishing.
<!-- ASTRYX:END -->

## Product Honesty & Accessibility (WCAG 2.1 AA Comprehensive)
- Label demo, degraded, simulated smart-home, and `.ics` download states truthfully; never auto-speak truncated/interrupted replies; never claim browser `SpeechRecognition` is local-only.
- Pair color with visible text labels and distinct icons/shapes for all voice (`idle`/`listening`/`processing`/`speaking`), tool, and degraded states.
- Use polite `aria-live` to announce voice state transitions and finalized replies once (never token-by-token; keep `aria-busy` while streaming).
- Keep ≥ 4.5:1 contrast, ≥ 36–44px touch targets with safe-area insets, full keyboard/Esc focus containment & return, and instant reveal under `prefers-reduced-motion`.
