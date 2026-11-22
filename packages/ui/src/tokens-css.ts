/**
 * Embedded Espresso-Fiori CSS token stylesheet for standalone offline HTML shells
 * (e.g., Desktop POS / Owner PWA) without external network requests.
 */
export const ESPRESSO_FIORI_TOKENS_CSS = `/* NexCore Espresso-Fiori Design Tokens (100% Offline, RTL Cairo + Tabular Numerals) */

:root,
[data-theme="light"] {
  color-scheme: light;
  --surface-canvas: #f8f8f8;
  --surface-base: #ffffff;
  --surface-subtle: #f3f3f3;
  --surface-hover: #ececec;
  --outline-subtle: #ededed;
  --outline-strong: #d4d4d4;
  --ink-primary: #171717;
  --ink-on-accent: #ffffff;
  --ink-secondary: #525252;
  --ink-muted: #737373;
  --tone-success-bg: #f0faf3;
  --tone-success-ink: #146c43;
  --tone-success-border: #bbf7d0;
  --tone-warning-bg: #fdf8ed;
  --tone-warning-ink: #9a3412;
  --tone-warning-border: #fde68a;
  --tone-danger-bg: #fff5f5;
  --tone-danger-ink: #b91c1c;
  --tone-danger-border: #fecaca;
  --tone-info-bg: #f1f8fe;
  --tone-info-ink: #0369a1;
  --tone-info-border: #bae6fd;
  --elevation-sm: 0 1px 2px rgba(17, 24, 39, 0.04), inset 0 1px 0 rgba(255, 255, 255, 0.7);
  --elevation-md: 0 4px 12px rgba(17, 24, 39, 0.06), 0 1px 3px rgba(17, 24, 39, 0.04);
  --elevation-lg: 0 12px 28px rgba(17, 24, 39, 0.1), 0 2px 6px rgba(17, 24, 39, 0.05);
  --elevation-xl: 0 24px 48px rgba(17, 24, 39, 0.16), 0 4px 12px rgba(17, 24, 39, 0.08);
  --radius-control: 8px;
  --radius-card: 12px;
  --radius-dialog: 16px;
  --radius-pill: 9999px;
  --control-height: 32px;
  --table-row-py: 7px;
  --card-pad: 14px;
  --touch-gap: 6px;
  --focus-ring: 0 0 0 2px var(--surface-base), 0 0 0 4px var(--ink-primary);
  --font-sans: 'Cairo', 'Segoe UI', Tahoma, system-ui, sans-serif;
}

[data-theme="dark"] {
  color-scheme: dark;
  --surface-canvas: #101419;
  --surface-base: #171c22;
  --surface-subtle: #1f262e;
  --surface-hover: #27303a;
  --outline-subtle: #2b3440;
  --outline-strong: #3e4a59;
  --ink-primary: #f3f4f6;
  --ink-on-accent: #101419;
  --ink-secondary: #c7cdd6;
  --ink-muted: #9aa4b2;
  --tone-success-bg: #0f2e1f;
  --tone-success-ink: #6ee7b7;
  --tone-success-border: #1e4d35;
  --tone-warning-bg: #2e220d;
  --tone-warning-ink: #fcd34d;
  --tone-warning-border: #594119;
  --tone-danger-bg: #331518;
  --tone-danger-ink: #fda4af;
  --tone-danger-border: #61262c;
  --tone-info-bg: #112638;
  --tone-info-ink: #7dd3fc;
  --tone-info-border: #1f4463;
  --elevation-sm: 0 1px 2px rgba(0, 0, 0, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.04);
  --elevation-md: 0 6px 16px rgba(0, 0, 0, 0.36), 0 1px 3px rgba(0, 0, 0, 0.24);
  --elevation-lg: 0 14px 32px rgba(0, 0, 0, 0.48), 0 4px 10px rgba(0, 0, 0, 0.3);
  --elevation-xl: 0 24px 56px rgba(0, 0, 0, 0.6), 0 6px 16px rgba(0, 0, 0, 0.36);
}

[data-density="compact"] {
  --control-height: 32px;
  --table-row-py: 7px;
  --card-pad: 14px;
  --touch-gap: 6px;
}

[data-density="cozy"] {
  --control-height: 44px;
  --table-row-py: 12px;
  --card-pad: 16px;
  --touch-gap: 10px;
}

html,
body {
  font-family: var(--font-sans);
  background-color: var(--surface-canvas);
  color: var(--ink-primary);
  direction: rtl;
}

.tabular-nums {
  font-variant-numeric: tabular-nums;
}

:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
}

::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}

::-webkit-scrollbar-track {
  background: transparent;
}

::-webkit-scrollbar-thumb {
  background: var(--outline-strong);
  border-radius: var(--radius-pill);
}

::-webkit-scrollbar-thumb:hover {
  background: var(--ink-muted);
}

@media print {
  .no-print {
    display: none !important;
  }

  .print-only {
    display: block !important;
  }

  body {
    background: #ffffff !important;
    color: #171717 !important;
  }
}
`;
