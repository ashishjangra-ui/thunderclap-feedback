// Browser and OS of the person commenting, e.g. { browser: 'Brave 159', os: 'Windows 11' }.

const BRANDS = [['Microsoft Edge', 'Edge'], ['Opera', 'Opera'], ['Vivaldi', 'Vivaldi'], ['Samsung Internet', 'Samsung Internet'], ['Brave', 'Brave'], ['Google Chrome', 'Chrome'], ['Chromium', 'Chromium']];
const UA_BROWSERS = [[/EdgA?\/(\d+)/, 'Edge'], [/EdgiOS\/(\d+)/, 'Edge'], [/OPR\/(\d+)/, 'Opera'], [/SamsungBrowser\/(\d+)/, 'Samsung Internet'], [/(?:Firefox|FxiOS)\/(\d+)/, 'Firefox'], [/(?:Chrome|CriOS)\/(\d+)/, 'Chrome'], [/Version\/(\d+(?:\.\d+)?).*Safari/, 'Safari']];

function fromUserAgent(ua) {
  const hit = UA_BROWSERS.map(([re, name]) => [re.exec(ua), name]).find(([m]) => m);
  let os = '';
  let m;
  if ((m = /Android (\d+)/.exec(ua))) os = `Android ${m[1]}`;
  else if ((m = /(?:iPhone|CPU) OS (\d+)[_.](\d+)/.exec(ua))) os = `${/iPad/.test(ua) ? 'iPadOS' : 'iOS'} ${m[1]}.${m[2]}`;
  // Browsers report "Windows NT 10.0" on 10 and 11 alike, and freeze the macOS version, so don't claim one.
  else if (/Windows/.test(ua)) os = 'Windows';
  else if (/Mac OS X/.test(ua)) os = navigator.maxTouchPoints > 1 ? 'iPadOS' : 'macOS';
  else if (/CrOS/.test(ua)) os = 'ChromeOS';
  else if (/Linux/.test(ua)) os = 'Linux';
  return { browser: hit ? `${hit[1]} ${hit[0][1]}` : '', os };
}

async function detect() {
  const out = fromUserAgent(navigator.userAgent);
  const uad = navigator.userAgentData;
  if (uad) {
    const brand = BRANDS.map(([full, name]) => [uad.brands.find((b) => b.brand === full), name]).find(([b]) => b);
    if (brand) out.browser = `${brand[1]} ${brand[0].version}`;
    try {
      const { platform, platformVersion } = await uad.getHighEntropyValues(['platformVersion']);
      const major = parseInt(platformVersion, 10);
      if (platform === 'Windows') out.os = major >= 13 ? 'Windows 11' : major >= 1 ? 'Windows 10' : 'Windows';
      else if (platform === 'macOS') out.os = major ? `macOS ${major}` : 'macOS';
      else if (platform === 'Android' && major) out.os = `Android ${major}`;
    } catch { /* blocked: keep the user-agent guess */ }
  }
  if (navigator.brave) out.browser = out.browser.replace(/^\S+/, 'Brave');
  return out;
}

let cached;
export function clientInfo() {
  cached ||= detect().catch(() => ({ browser: '', os: '' }));
  return cached;
}
