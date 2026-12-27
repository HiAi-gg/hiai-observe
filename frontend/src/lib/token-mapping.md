# Theme in the Observe dashboard

Colours, radii and fonts come from `@hiai-gg/hiai-ui` 1.9.0. `src/app.css` imports the canonical tokens, the `hiai` surface style and the font presets.

- **Light:** the package `:root` tokens.
- **Dark:** `.dark` plus `.theme-observe`, a neutral palette with teal accents. `.theme-observe` is dark-only, so both classes are switched together by `applyColorMode` in `src/lib/theme.ts` and by the inline script in `src/app.html`.
- **Local override:** `--destructive` is lighter in dark mode, because Observe prints it as text.

Use semantic tokens (`text-destructive`, `bg-success/10`, `var(--primary-foreground)`) and no fixed Tailwind colours, or one of the modes becomes unreadable. The public status page is the exception: it has its own light design.
