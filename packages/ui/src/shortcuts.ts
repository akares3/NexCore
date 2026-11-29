export type PosShortcutAction =
  | 'focus_barcode'
  | 'hold_cart'
  | 'checkout'
  | 'clear_or_close';

export interface HeldCartEntry<T = unknown> {
  id: string;
  label: string;
  heldAt: string;
  branchId: string;
  userId: string;
  items: T[];
  customerId?: string;
  notes?: string;
}

/**
 * Detects Ctrl+K / Cmd+K across both English and Arabic (physical `KeyK`) keyboard layouts.
 */
export function isAwesomeBarShortcut(event: {
  ctrlKey: boolean;
  metaKey: boolean;
  code?: string;
  key: string;
}): boolean {
  if (!event.ctrlKey && !event.metaKey) {
    return false;
  }
  return event.code === 'KeyK' || event.key.toLowerCase() === 'k';
}

/**
 * Maps POS keyboard shortcuts (F2, F4, F9, Escape) to deterministic actions.
 */
export function matchPosShortcut(key: string): PosShortcutAction | null {
  switch (key.trim()) {
    case 'F2':
      return 'focus_barcode';
    case 'F4':
      return 'hold_cart';
    case 'F9':
      return 'checkout';
    case 'Escape':
    case 'Esc':
      return 'clear_or_close';
    default:
      return null;
  }
}

/**
 * Serializes locally parked POS carts for branch/user scoped localStorage persistence.
 */
export function serializeHeldCarts<T>(entries: readonly HeldCartEntry<T>[]): string {
  return JSON.stringify(entries);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Parses serialized held carts safely, discarding malformed payloads without throwing.
 */
export function parseHeldCarts<T>(raw: string | null | undefined): HeldCartEntry<T>[] {
  if (!raw || typeof raw !== 'string') {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const valid: HeldCartEntry<T>[] = [];
    for (const entry of parsed) {
      if (!isRecord(entry)) continue;
      if (
        typeof entry['id'] !== 'string' ||
        typeof entry['label'] !== 'string' ||
        typeof entry['heldAt'] !== 'string' ||
        typeof entry['branchId'] !== 'string' ||
        typeof entry['userId'] !== 'string' ||
        !Array.isArray(entry['items'])
      ) {
        continue;
      }
      valid.push({
        id: entry['id'],
        label: entry['label'],
        heldAt: entry['heldAt'],
        branchId: entry['branchId'],
        userId: entry['userId'],
        items: entry['items'] as T[],
        customerId: typeof entry['customerId'] === 'string' ? entry['customerId'] : undefined,
        notes: typeof entry['notes'] === 'string' ? entry['notes'] : undefined,
      });
    }
    return valid;
  } catch {
    return [];
  }
}
