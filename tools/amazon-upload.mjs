// Uploads a new APK to an EXISTING app on the Amazon Appstore (App Submission API).
// Usage: node tools/amazon-upload.mjs path/to/app-release.apk
// Needs env: AMAZON_CLIENT_ID, AMAZON_CLIENT_SECRET, AMAZON_APP_ID
import { readFileSync } from 'node:fs';

const BASE = 'https://developer.amazon.com/api/appstore';
const { AMAZON_CLIENT_ID: id, AMAZON_CLIENT_SECRET: secret, AMAZON_APP_ID: appId } = process.env;
const apkPath = process.argv[2];
if (!id || !secret || !appId || !apkPath) { console.log('Amazon upload skipped: missing secrets or APK path'); process.exit(0); }

const fail = (msg) => { console.error('Amazon upload failed: ' + msg); process.exit(1); };

async function token() {
  const r = await fetch('https://api.amazon.com/auth/o2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: secret, scope: 'appstore::apps:readwrite' }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) fail(`token request ${r.status} ${j.error || ''} ${j.error_description || ''}`);
  return j.access_token;
}

const auth = { Authorization: 'Bearer ' + await token() };
async function call(method, path, headers = {}, body) {
  const r = await fetch(BASE + path, { method, headers: { ...auth, ...headers }, body });
  const text = await r.text();
  let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
  return { ok: r.ok, status: r.status, etag: r.headers.get('etag'), json, text };
}

// 1. open edit (reuse an already open one, only one is allowed)
let ed = await call('POST', `/v1/applications/${appId}/edits`);
if (!ed.ok) {
  const act = await call('GET', `/v1/applications/${appId}/edits`);
  if (!act.ok || !act.json?.id) fail(`could not create or find an edit (${ed.status}): ${ed.text.slice(0, 300)}`);
  ed = act;
}
const editId = ed.json.id;
console.log('Amazon edit:', editId);

// 2. find the current APK and replace it (keeps device targeting)
const list = await call('GET', `/v1/applications/${appId}/edits/${editId}/apks`);
if (!list.ok || !Array.isArray(list.json) || !list.json.length) fail(`no APK found in the app (${list.status}). Upload the first APK by hand once.`);
const apkId = list.json[0].id;
const one = await call('GET', `/v1/applications/${appId}/edits/${editId}/apks/${apkId}`);
if (!one.ok || !one.etag) fail(`could not read APK etag (${one.status})`);
const up = await call('PUT', `/v1/applications/${appId}/edits/${editId}/apks/${apkId}/replace`,
  { 'Content-Type': 'application/vnd.android.package-archive', 'If-Match': one.etag }, readFileSync(apkPath));
if (!up.ok) fail(`APK upload ${up.status}: ${up.text.slice(0, 300)}`);
console.log('APK uploaded');

// 2b. Amazon refuses to commit without "recent changes" (release notes) for each language
const lang = process.env.AMAZON_LANG || 'en-US';
const notes = process.env.AMAZON_RELEASE_NOTES || 'Bug fixes and performance improvements.';
const lp = `/v1/applications/${appId}/edits/${editId}/listings/${lang}`;
const lst = await call('GET', lp);
if (!lst.ok || !lst.json || !lst.etag) fail(`could not read ${lang} listing (${lst.status}): ${lst.text.slice(0, 300)}`);
const putL = await call('PUT', lp, { 'Content-Type': 'application/json', 'If-Match': lst.etag }, JSON.stringify({ ...lst.json, recentChanges: notes }));
if (!putL.ok) fail(`release notes update ${putL.status}: ${putL.text.slice(0, 300)}`);
console.log('Release notes set');

const cur = await call('GET', `/v1/applications/${appId}/edits/${editId}`);
if (!cur.ok || !cur.etag) fail(`could not read edit etag (${cur.status})`);
const cm = await call('POST', `/v1/applications/${appId}/edits/${editId}/commit`, { 'If-Match': cur.etag });
if (!cm.ok) fail(`commit ${cm.status}: ${cm.text.slice(0, 300)}`);
console.log('Submitted to Amazon for review. It can take several hours to go live.');
