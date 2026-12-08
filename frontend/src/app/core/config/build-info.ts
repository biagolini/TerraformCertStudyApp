/**
 * When this bundle was built.
 *
 * The value is a compile-time constant substituted by the build itself, not
 * fetched at runtime. That is the point: a stale bundle served from a browser
 * or CloudFront cache still carries the timestamp of whenever it was built, so
 * comparing it with the last deploy shows whether you are looking at the
 * version you just shipped or an old copy a cache handed back.
 *
 * `CERT_STUDY_BUILD_TIME` is a global injected through the application
 * builder's `define` option. angular.json defines an empty default so a plain
 * `ng build`, `ng serve` and the test runner compile; `deploy_frontend.sh`
 * overrides it with the real instant via `ng build --define`. The value is an
 * ISO 8601 string in UTC.
 */

declare const CERT_STUDY_BUILD_TIME: string;

/** The build instant (ISO 8601, UTC), or '' when the app was not built by the deploy script. */
export const BUILD_TIME: string =
  typeof CERT_STUDY_BUILD_TIME === 'string' ? CERT_STUDY_BUILD_TIME : '';

/**
 * `YYYY-MM-DD HH:mm TZ` in the viewer's own time zone (a stable string to read
 * off and compare with a deploy, not a friendly date), or '' when the input is
 * empty or not a valid date. The `en-CA` locale is the lever: it formats a
 * date as year-month-day and, with `hour12: false`, a 24 hour clock.
 */
export function formatBuildTime(iso: string): string {
  if (!iso) return '';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '';

  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZoneName: 'short',
  }).formatToParts(parsed);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  // Some engines emit "24" for midnight on a 24 hour clock.
  const hour = get('hour') === '24' ? '00' : get('hour');
  return `${get('year')}-${get('month')}-${get('day')} ${hour}:${get('minute')} ${get('timeZoneName')}`.trim();
}
