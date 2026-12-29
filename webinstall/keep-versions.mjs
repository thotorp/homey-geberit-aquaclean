// Keeps the last versions of the proxy firmware on the install site, so the app can offer
// to go back to one ("Firmware update" in the repair screen of a proxy).
//
// GitHub Pages holds only what the last run uploaded, so the earlier versions are fetched
// from the page as it is now and put into the new one. Every version, the current one
// included, has a folder with its manifest and its .ota.bin files; versions.json lists
// them, the newest first. Anything that cannot be fetched, or has the wrong checksum,
// stops the run: the page then stays as it was, with nothing lost.
//
// A version that is out never changes: when the current one is on the page already and a
// new build of it differs (the cache of the build is gone, say), the published images are
// used. And a version that lacks a chip the page has firmware for is not published.
//
// Usage: node keep-versions.mjs <site/firmware> <https://.../firmware/> [how many]

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
  const must = async (url) => {
    const body = await get(url);
    if (!body) throw new Error(`${url} is not there`);
    return body;
  };
  const json = async (url) => JSON.parse((await must(url)).toString('utf8'));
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
  const published = await json(`${page}manifest.json`);
  if (published.version === current.version) {
    const sums = ({ builds }) => builds.map(({ chipFamily, ota }) => `${chipFamily} ${ota.md5}`).sort().join();
    if (sums(published) !== sums(current)) {
      console.log(`::warning::Firmware ${current.version} is out already, and this build differs from it. `
        + 'The published images are kept. If the firmware was changed, raise the version in base.yaml.');
      for (const { ota, parts } of published.builds) {
        const image = await must(page + ota.path);
        check(ota.path, image, ota.md5);
        writeFileSync(join(dir, ota.path), image);
        for (const { path } of parts) {
          const usb = await must(page + path);
          if (!/^[\w.-]+\.bin$/.test(path) || usb.length < image.length) throw new Error(`${path} is damaged`);
          writeFileSync(join(dir, path), usb);
        }
      }
      current.builds = published.builds;
      writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(current, null, 2)}\n`);
    }
  }
  const chips = current.builds.map(({ chipFamily }) => chipFamily);
  const lost = published.builds.map(({ chipFamily }) => chipFamily).filter((chip) => !chips.includes(chip));
  if (lost.length) throw new Error(`no build for ${lost.join(', ')}, which the page has now`);
  if (!isVersion(current.version)) throw new Error(`"${current.version}" is not a version`);
  write(current, (file) => readFileSync(join(dir, file)));

  const online = (await json(`${page}versions.json`)).versions.filter(isVersion);
  // Later than the current one: withdrawn on purpose, by publishing an older version again.
  const earlier = online
    .filter((version) => newestFirst(current.version, version) < 0)
    .sort(newestFirst)
    .slice(0, keep - 1);
  for (const version of earlier) {
    const base = `${page}${version}/`;
    const manifest = await json(`${base}manifest.json`);
    if (manifest.version !== version) throw new Error(`${base}manifest.json is of version ${manifest.version}`);
    const files = new Map();
    for (const { ota } of manifest.builds) {
      files.set(ota.path, await must(base + ota.path));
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
