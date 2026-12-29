// Stops the build when the version of the proxy firmware has no entry in changelog.json.
//
// The app and the installer page show that entry. A firmware change under a number that is
// out already is not seen here: keep-versions.mjs warns about it, and keeps what is out.
//
// Usage: node check-version.mjs [base.yaml] [changelog.json]

import { readFileSync } from 'node:fs';

export function checkVersion(yaml, changelog) {
  const [, version] = /^ {2}project:\r?\n(?: {4}.*\r?\n)*? {4}version: "([\d.]+)"/m.exec(yaml) || [];
  if (!version) throw new Error('base.yaml has no project version');
  if (!changelog[version] || !changelog[version].en) throw new Error(`changelog.json has no entry for ${version}`);
  return version;
}

if (process.argv[1] && process.argv[1].endsWith('check-version.mjs')) {
  const [yaml = 'esphome/webinstall/base.yaml', changelog = 'webinstall/changelog.json'] = process.argv.slice(2);
  console.log(`Firmware version ${checkVersion(readFileSync(yaml, 'utf8'), JSON.parse(readFileSync(changelog, 'utf8')))}`);
}
