/**
 * Applies the colour mode to <html>. Light is the hiai-ui canon; dark adds
 * `.theme-observe`, which is a dark-only palette and must not stay on in light.
 * The inline script in app.html does the same before first paint.
 */
export function applyColorMode(dark: boolean, root: HTMLElement = document.documentElement): void {
  root.classList.toggle("dark", dark);
  root.classList.toggle("theme-observe", dark);
  root.dataset.mode = dark ? "dark" : "light";
}
