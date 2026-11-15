// How Smart Filler reaches the website (docs/phase-2-extension.md). A download from the website carries connection.json
// with the website's address and the person's key; then nothing is set by hand. A copy loaded straight from the repo
// has none, and uses the Server URL and Access key from Settings (the admin's own copy on the server).
// Loaded by the side panel (a classic script) and the background worker (a module), so it sets globalThis.SFConnection.
(function (g) {
  if (g.SFConnection) return;
  let loaded = null;

  // { server, key, site } from the download, or null.
  async function load() {
    if (loaded) return loaded.value;
    let value = null;
    try {
      const res = await fetch(chrome.runtime.getURL('connection.json'));
      if (res.ok) {
        const c = await res.json();
        if (c && typeof c.server === 'string' && typeof c.key === 'string') value = { server: c.server.replace(/\/+$/, ''), key: c.key, site: c.site || '' };
      }
    } catch (e) { /* no file: a copy from the repo */ }
    loaded = { value };
    return value;
  }

  // A random id this Chrome keeps, so the website can list and remove it.
  async function device() {
    const { device: d } = await chrome.storage.local.get('device');
    if (d) return d;
    const made = 'c' + crypto.randomUUID().replace(/-/g, '');
    await chrome.storage.local.set({ device: made });
    return made;
  }

  const version = () => chrome.runtime.getManifest().version;

  // Where calls go, and the key they carry: the download's, else Settings'.
  async function target(settings) {
    const c = await load();
    return { base: c ? c.server : ((settings && settings.tailorUrl) || 'http://localhost:5070').replace(/\/+$/, ''),
      key: c ? c.key : ((settings && settings.accessKey) || '') };
  }

  async function headers(settings, extra = {}) {
    const { key } = await target(settings);
    return { ...extra, ...(key ? { 'X-Job-Apply-Key': key } : {}), 'X-Job-Apply-Device': await device(), 'X-Job-Apply-Version': version() };
  }

  // The one-time sign-in on this Chrome with the website's email and password. The password is sent once and never kept.
  async function signIn(settings, email, password) {
    const { base } = await target(settings);
    let res;
    try {
      res = await fetch(base + '/sign-in', { method: 'POST', headers: await headers(settings, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ email, password, device: await device(), version: version() }) });
    } catch (e) {
      return { ok: false, message: `The website isn't reachable at ${base}.` };
    }
    const body = await res.json().catch(() => ({}));
    if (res.ok && body.ok) await chrome.storage.local.set({ signedIn: { name: body.name || '', at: Date.now() } });
    return res.ok ? body : { ok: false, message: body.message || `The website answered ${res.status}.` };
  }

  // A 401 that asks for the one-time sign-in clears it, so the panel shows its sign-in screen.
  async function noteRefusal(res) {
    if (res.status !== 401) return null;
    const body = await res.clone().json().catch(() => ({}));
    if (body.signIn) await chrome.storage.local.remove('signedIn');
    return body.message || 'The website refused this Smart Filler. Download it again from the website.';
  }

  // Newer than this copy: the website says so in a header on every answer.
  const isNewer = (latest, mine = version()) => {
    const a = String(latest || '').split('.').map(Number), b = String(mine).split('.').map(Number);
    for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
    return false;
  };
  async function noteLatest(res) {
    const latest = res.headers.get('X-Smart-Filler-Latest');
    if (latest && isNewer(latest)) await chrome.storage.local.set({ newerVersion: latest });
  }

  g.SFConnection = { load, device, version, target, headers, signIn, noteRefusal, noteLatest, isNewer };
})(globalThis);
