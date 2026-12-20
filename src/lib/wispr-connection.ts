// The owner's Wispr Flow connection as Account shows it (S-12). The server writes
// public.wispr_connections; the device only reads it. Online only, not part of offline sync.

export type WisprConnection = {
  status: 'connected' | 'expired';
  connectedAt: Date;
  /** Last successful check of Wispr for new meetings (the sweep, S-12 phase 2). */
  checkedAt: Date | null;
};

/** null: not connected (no row). */
export function connectionFromRow(row: Record<string, unknown> | null): WisprConnection | null {
  if (!row || (row.status !== 'connected' && row.status !== 'expired')) return null;
  return {
    status: row.status,
    connectedAt: new Date(row.connected_at as string),
    checkedAt: typeof row.checked_at === 'string' ? new Date(row.checked_at) : null,
  };
}

const timeLabel = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const dayTimeLabel = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** "Not connected" · "Connected · checked 10:40" · "Connected · not checked yet" · "Sign-in expired". */
export function connectionText(connection: WisprConnection | null, now: Date): string {
  if (!connection) return 'Not connected';
  if (connection.status === 'expired') return 'Sign-in expired';
  if (!connection.checkedAt) return 'Connected · not checked yet';
  const at = sameDay(connection.checkedAt, now) ? timeLabel.format(connection.checkedAt) : dayTimeLabel.format(connection.checkedAt);
  return `Connected · checked ${at}`;
}

/** What to say once after Wispr sends the owner back (?wispr=…); null for anything else. */
export function signInResultText(param: unknown): string | null {
  if (param === 'connected') return 'Wispr Flow connected. Meetings that end from now on become tasks.';
  if (param === 'failed') return "Wispr Flow sign-in didn't finish. Try Connect again.";
  return null;
}
