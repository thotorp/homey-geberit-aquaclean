// Keeps the last versions of the proxy firmware on the install site, so the app can offer
// to go back to one ("Firmware update" in the repair screen of a proxy).
//
// GitHub Pages holds only what the last run uploaded, so the earlier versions are fetched
// from the page as it is now and put into the new one. Every version, the current one
// included, has a folder with its manifest and its .ota.bin files; versions.json lists
// them, the newest first. Anything that cannot be fetched, or has the wrong checksum,
// stops the run: the page then stays as it was, with nothing lost.
//
// Usage: node keep-versions.mjs <site/firmware> <https://.../firmware/> [how many]

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const numbers = (version) => version.split('.').map(Number);
export const isVersion = (version) => /^\d+(\.\d+){1,3}$/.test(version);
export const newestFirst = (a, b) => {
  const [x, y] = [numbers(a), numbers(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) if ((x[i] || 0) !== (y[i] || 0)) return (y[i] || 0) - (x[i] || 0);
  return 0;
};

/** The manifest of a kept version: what an update over Wi-Fi needs, without the USB images. */
const otaOnly = (manifest) => ({
  name: manifest.name,
  version: manifest.version,
  builds: manifest.builds.map(({ chipFamily, ota }) => ({ chipFamily, ota })),
});

function check(file, body, md5) {
  if (!/^[\w.-]+\.bin$/.test(file)) throw new Error(`${file}: not a plain file name`);
  const found = createHash('md5').update(body).digest('hex');
  if (found !== md5) throw new Error(`${file}: checksum ${found}, the manifest says ${md5}`);
}

export async function keepVersions({ dir, page, keep = 3, get }) {
  const write = (manifest, bodyOf) => {
    const folder = join(dir, manifest.version);
    mkdirSync(folder, { recursive: true });
    for (const { ota } of manifest.builds) {
      const body = bodyOf(ota.path);
      check(ota.path, body, ota.md5);
      writeFileSync(join(folder, ota.path), body);
    }
    writeFileSync(join(folder, 'manifest.json'), `${JSON.stringify(otaOnly(manifest), null, 2)}\n`);
  };

  const current = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  if (!isVersion(current.version)) throw new Error(`"${current.version}" is not a version`);
  // A folder that is there already was put there by the workflow.
  const here = readdirSync(dir).filter((name) => isVersion(name) && existsSync(join(dir, name, 'manifest.json')));
  write(current, (file) => readFileSync(join(dir, file)));

  const listed = await get(`${page}versions.json`);
  const online = listed ? JSON.parse(listed.toString('utf8')).versions.filter(isVersion) : [];
  // Later than the current one: withdrawn on purpose, by publishing an older version again.
  const earlier = [...new Set([...here, ...online])]
    .filter((version) => newestFirst(current.version, version) < 0)
    .sort(newestFirst)
    .slice(0, keep - 1);
  for (const version of earlier.filter((v) => !here.includes(v))) {
    const base = `${page}${version}/`;
    const body = await get(`${base}manifest.json`);
    if (!body) throw new Error(`${base}manifest.json is not there`);
    const manifest = JSON.parse(body.toString('utf8'));
    if (manifest.version !== version) throw new Error(`${base}manifest.json is of version ${manifest.version}`);
    const files = new Map();
    for (const { ota } of manifest.builds) {
      const image = await get(base + ota.path);
      if (!image) throw new Error(`${base}${ota.path} is not there`);
      files.set(ota.path, image);
    }
    write(manifest, (file) => files.get(file));
  }
  const versions = [current.version, ...earlier];
  writeFileSync(join(dir, 'versions.json'), `${JSON.stringify({ versions }, null, 2)}\n`);
  return versions;
}

/** The body, or null when the page has no such file. */
async function fetchBody(url) {
  const response = await fetch(`${url}?t=${Date.now()}`, { cache: 'no-store' });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

if (process.argv[1] && process.argv[1].endsWith('keep-versions.mjs')) {
  const [dir, page, keep] = process.argv.slice(2);
  const versions = await keepVersions({ dir, page, keep: Number(keep) || 3, get: fetchBody });
  console.log(`Versions on the page: ${versions.join(', ')}`);
}
