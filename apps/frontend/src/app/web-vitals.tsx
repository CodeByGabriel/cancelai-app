'use client';

import { useReportWebVitals } from 'next/web-vitals';

export function WebVitals() {
  useReportWebVitals((metric) => {
    if (process.env.NODE_ENV === 'development') {
      // eslint-disable-next-line no-console
      console.debug(`[WebVitals] ${metric.name}: ${Math.round(metric.value)}${metric.name === 'CLS' ? '' : 'ms'}`);
      return;
    }

    if (typeof navigator === 'undefined' || !navigator.sendBeacon) return;

    const body = JSON.stringify({
      name: metric.name,
      value: metric.value,
      id: metric.id,
      label: metric.label,
    });

    navigator.sendBeacon('/api/vitals', new Blob([body], { type: 'application/json' }));
  });

  return null;
}
