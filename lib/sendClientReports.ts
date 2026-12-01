import type { ClientReport } from './clientReports.ts';

/** What the browser knows that helps read a report. Every one is absent somewhere. */
export function deviceDetails(): Record<string, unknown> {
  const nav = navigator as Navigator & {
    deviceMemory?: number;
    connection?: { effectiveType?: string; downlink?: number };
  };
  const heap = (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory?.usedJSHeapSize;
  return {
    online: nav.onLine,
    network: nav.connection?.effectiveType,
    downlinkMbps: nav.connection?.downlink,
    deviceMemoryGb: nav.deviceMemory,
    heapMb: typeof heap === 'number' ? Math.round(heap / (1024 * 1024)) : undefined,
    hidden: document.visibilityState === 'hidden',
  };
}

/** True once the server has the reports. Never throws. */
export async function sendClientReports(reports: ClientReport[]): Promise<boolean> {
  try {
    const res = await fetch('/api/client-reports', {
      method: 'POST',
      keepalive: true,
      // Signed out, this path redirects to the login page; following it would read as success.
      redirect: 'manual',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reports }),
    });
    return res.status === 204;
  } catch {
    return false;
  }
}
