'use strict';

// Navigation and scripting are separate. A platform may redirect to its own
// account pages; only the exact adapter hosts have access to the bridge.
const domains = {
  boss: ['zhipin.com'],
  zhaopin: ['zhaopin.com'],
  job51: ['51job.com', 'yingjiesheng.com'],
};
function platformOf(value) {
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return null;
  for (const [site, hosts] of Object.entries(domains)) {
    if (hosts.some(host => url.hostname === host || url.hostname.endsWith('.' + host))) return site;
  }
  return null;
}
function consolePage(value, origin) {
  try {
    const url = new URL(value);
    return url.origin === origin && !url.username && !url.password
      && ['/', '/job-report', '/job-history'].includes(url.pathname);
  } catch { return false; }
}
module.exports = {platformOf, consolePage};
