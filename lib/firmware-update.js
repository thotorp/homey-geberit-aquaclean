'use strict';

// "Look for an update" of the repair view "Firmware", for the ESP32 that runs the ESPHome
// proxy. What is published on this app's own GitHub page is compared with what the board
// runs, with what changed since; only when the user says so is the image fetched, checked
// and sent to the board over Wi-Fi (lib/esphome-ota.js).
//
// The page is the web installer's own: it has a manifest of ESP Web Tools with the
// version, and per chip the .ota.bin and its checksum.
//
// What is refused, because a wrong image would cost the user the USB cable:
//   - a board that does not say it runs the installer's firmware (its ESPHome project).
//     Somebody's own build has Wi-Fi in it, and the published image would not;
//   - a test version ("1.4.0-test1"): it is ahead of the published one in ways a
//     version number does not tell.
//
// An older version is never called an update. The page of the proxy keeps the last few
// versions, and those are listed with what each brought, to go back to on purpose.
//
// The proxy can also be kept up to date by itself (tick). That is off until the user
// switches it on, takes only a newer version, waits until the toilet is not in use, and
// gives a version up after three failures. Going back to an earlier version switches it
// off, or the newer one would be back within the hour.
//
// While that is off, the page is looked at once a day and the user is told of a newer
// version, once per version. Telling is all: nothing is installed.

const https = require('node:https');
const crypto = require('node:crypto');
const { sendFirmware } = require('./esphome-ota');
const { normalizeLanguage, FALLBACK } = require('./languages');
const { translate } = require('./i18n');

const PROXY_PAGE = 'https://thotorp.github.io/homey-geberit-aquaclean/';

const PROXY_PROJECT = 'torp93.geberit_aquaclean_proxy';

const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const RESTART_MS = 180000;
const MAX_EARLIER = 5;
const AUTO_LOOK_MS = 60 * 60 * 1000;
const AUTO_TRIES = 3;
const NEWS_LOOK_MS = 24 * 60 * 60 * 1000;
// Not the moment: tried again at the next tick.
const AUTO_SOON = new Set(['SEATED', 'MAINTENANCE', 'BUSY', 'STOPPED']);
// The network, not the version: not counted, but tried less and less often.
const AUTO_LATER = new Set(['DOWNLOAD', 'OFFLINE', 'OTA_CONNECT']);
const AUTO_WAIT_MAX_MS = 12 * 60 * 60 * 1000;
// Nothing is installed by itself while somebody has the view open.
const WATCHED_MS = 60 * 1000;
// What a look found is shown and may be installed for this long.
const FOUND_MS = 10 * 60 * 1000;

// The chip as the manifest names it, and as the header of an image numbers it.
const CHIPS = Object.freeze([
  { family: 'ESP32-C3', id: 5, board: /esp32-?c3/i },
  { family: 'ESP32-C6', id: 13, board: /esp32-?c6(?!\d)/i },
  { family: 'ESP32-S3', id: 9, board: /esp32-?s3/i },
  { family: 'ESP32', id: 0, board: /^esp32dev$/i },
]);

const text = (value) => String(value === null || value === undefined ? '' : value).trim();
const coded = (message, code, extra = {}) => Object.assign(new Error(message), { code, ...extra });

/** The chip family of an ESPHome board name ("esp32-c3-devkitm-1"), or null. */
function chipOf(model) {
  const chip = CHIPS.find((c) => c.board.test(text(model)));
  return chip ? chip.family : null;
}

/** The numbers of a released version ("1.3"), or null for anything else ("1.4.0-test1"). */
function release(version) {
  const found = /^v?(\d+(?:\.\d+){1,3})$/.exec(text(version));
  return found ? found[1].split('.').map(Number) : null;
}

function compare(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const difference = (a[i] || 0) - (b[i] || 0);
    if (difference) return Math.sign(difference);
  }
  return 0;
}

/** Why a board cannot be updated from the page ('own_build', 'test_build', 'chip'), or null. */
function refusal(info, project) {
  if (text(info && info.projectName).toLowerCase() !== project) return 'own_build';
  if (!release(info.projectVersion)) return 'test_build';
  return chipOf(info.model) ? null : 'chip';
}

/** GET over https, at most maxBytes, following no redirect: the pages answer directly. */
function get(url, { maxBytes = MAX_TEXT_BYTES, timeoutMs = 8000, onProgress = () => {} } = {}) {
  return new Promise((resolve, reject) => {
    const failed = (why, status) => reject(coded(`${url}: ${why}`, status === 404 ? 'NOT_PUBLISHED' : 'DOWNLOAD', { status }));
    const request = https.get(url, { headers: { 'user-agent': 'homey-app', 'cache-control': 'no-cache' } }, (response) => {
      const { statusCode } = response;
      if (statusCode !== 200) {
        response.resume();
        failed(`HTTP ${statusCode}`, statusCode);
        return;
      }
      const total = Number(response.headers['content-length']) || 0;
      const chunks = [];
      let size = 0;
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) { request.destroy(new Error('too large')); return; }
        chunks.push(chunk);
        if (total) onProgress(Math.min(1, size / total));
      });
      response.on('end', () => (response.complete ? resolve(Buffer.concat(chunks)) : failed('cut off')));
      response.on('error', (error) => failed(error.message));
    });
    request.setTimeout(timeoutMs, () => request.destroy(new Error('no answer')));
    request.on('error', (error) => failed(error.message));
  });
}

/**
 * The image a manifest has for a chip: { version, url, md5, sha256 }. Throws
 * NOT_PUBLISHED when it has none, or when the entry is not what the installer writes:
 * the file has to stand next to its manifest.
 */
function imageOf(manifest, family, manifestUrl) {
  const build = ((manifest && manifest.builds) || []).find((b) => b && b.chipFamily === family);
  const ota = (build && build.ota) || {};
  if (!release(manifest && manifest.version) || !/^[\w.-]+\.bin$/.test(text(ota.path)) || !/^[0-9a-f]{32}$/i.test(text(ota.md5))) {
    throw coded(`${manifestUrl}: no image for ${family}`, 'NOT_PUBLISHED');
  }
  return {
    version: text(manifest.version), url: new URL(ota.path, manifestUrl).href, md5: ota.md5.toLowerCase(), sha256: text(ota.sha256).toLowerCase() || null,
  };
}

/** Throws DAMAGED unless the file is the one the manifest names, and an app image for the chip. */
function checkImage(image, { md5, sha256 }, family) {
  const sum = (kind) => crypto.createHash(kind).update(image).digest('hex');
  const chip = CHIPS.find((c) => c.family === family);
  if (sum('md5') !== md5 || (sha256 && sum('sha256') !== sha256)) throw coded('the checksum of the image does not match', 'DAMAGED');
  if (image.length < 1024 || image[0] !== 0xe9 || !chip || image.readUInt16LE(12) !== chip.id) throw coded(`not an app image for ${family}`, 'DAMAGED');
}

/** The versions of a changelog later than `from` and up to `to`, the newest first. */
function between(versions, from, to) {
  const low = release(from);
  const high = release(to);
  return versions
    .map((version) => [version, release(version)])
    .filter(([, v]) => v && low && high && compare(v, low) > 0 && compare(v, high) <= 0)
    .sort((a, b) => compare(b[1], a[1]))
    .map(([version]) => version);
}

/** What one version brought, in the user's language; '' when the changelog does not say. */
function noteOf(changelog, version, language) {
  const entry = (changelog && typeof changelog === 'object' && changelog[version]) || {};
  return text(entry[normalizeLanguage(language)] || entry[FALLBACK]);
}

/** What changed, from { "1.1": { en, no, ... } }: [{ version, text }] in the user's language. */
function notesFromJson(changelog, from, to, language) {
  const all = changelog && typeof changelog === 'object' ? changelog : {};
  return between(Object.keys(all), from, to)
    .map((version) => ({ version, text: noteOf(all, version, language) }))
    .filter((note) => note.text);
}

// What went wrong, in the user's language, by the code of the error.
const FAILURES = {
  DOWNLOAD: 'repair.firmware.fail_download',
  NOT_PUBLISHED: 'repair.firmware.fail_not_published',
  DAMAGED: 'repair.firmware.fail_damaged',
  OTA_LOCKED: 'repair.firmware.fail_locked',
  OTA_CONNECT: 'repair.firmware.fail_connect',
  OTA_LOST: 'repair.firmware.fail_lost',
  OTA_REFUSED: 'repair.firmware.fail_refused',
  OTA_UNCERTAIN: 'repair.firmware.fail_not_back',
  NOT_BACK: 'repair.firmware.fail_not_back',
  NOT_UPDATED: 'repair.firmware.fail_not_updated',
  OFFLINE: 'repair.firmware.fail_offline',
  SEATED: 'repair.firmware.fail_seated',
  MAINTENANCE: 'repair.firmware.fail_maintenance',
  BUSY: 'repair.firmware.fail_busy',
};

// One upload per board at a time, also when two devices share a proxy.
const uploading = new Set();
// The same for telling of a newer version.
const asking = new Set();

/**
 * The updates of one device. board, what the device gives:
 *   host()      the address of the ESP32
 *   info()      its device information { projectName, projectVersion, model }, freshly
 *               asked for where that is possible; rejects when it cannot be reached
 *   hold(on)    keep off the board while it is being updated, and take it up again
 *   ready()     throws SEATED or MAINTENANCE when it is not the moment
 *   back(ms)    resolves with the device information once the board runs again
 *   auto        for updating by itself:
 *                 read(), write(value)  what the user chose { on, hour, failed }
 *                 quiet()               throws when the toilet may be in use
 *                 hour()                the hour of the day where the Homey is
 *                 done(version)         tells the user it was installed
 *   news        for telling of a newer version while that is off:
 *                 read(), write(value)  when was looked, and the version told of { at, version }
 *                 tell(version)         tells the user there is one
 * fetch, send and now: replaced in tests.
 */
class FirmwareUpdater {
  constructor({ homey, board, log = () => {}, fetch = get, send = sendFirmware, now = Date.now }) {
    this._homey = homey;
    this._board = board;
    this._log = log;
    this._fetch = fetch;
    this._send = send;
    this._now = now;
    this._autoLookedAt = null;
    this._autoWait = AUTO_LOOK_MS;
    this._newsTriedAt = null;
    this._watchedAt = null;
    this._ticking = false;
    this._found = null;
    this._job = null;
  }

  get busy() { return Boolean(this._job && this._job.running); }

  /** status(), asked for by the view every other second while it is open. */
  watch() {
    this._watchedAt = this._now();
    return this.status();
  }

  /** What the last look found, unless that is a while ago. */
  _recent() {
    return this._found && this._now() - this._found.at < FOUND_MS ? this._found : null;
  }

  /** What the view shows: nothing here waits for the network. */
  status() {
    const job = this._job;
    const found = this._recent();
    return {
      auto: this._board.auto ? { on: this._auto().on, hour: this._auto().hour } : null,
      found: found ? { ...found.shown } : null,
      job: job ? { phase: job.phase, percent: job.percent, version: job.version, message: job.message } : null,
    };
  }

  _failure(error) {
    const key = FAILURES[error && error.code];
    return key ? translate(this._homey, key) : translate(this._homey, 'repair.firmware.fail_other', { message: text(error && error.message) });
  }

  /** What the user chose: on, and at which hour (null: as soon as there is one). */
  _auto() {
    const { on, hour, failed } = this._board.auto.read() || {};
    return {
      on: on === true,
      hour: Number.isInteger(hour) && hour >= 0 && hour < 24 ? hour : null,
      failed: failed && typeof failed === 'object' ? { version: text(failed.version), count: Number(failed.count) || 0 } : null,
    };
  }

  /** Whether to go on by itself now: switched on, the right hour, and nobody has the view open. */
  _autoNow() {
    const { on, hour } = this._auto();
    if (!on || (hour !== null && this._board.auto.hour() !== hour)) return false;
    return !this._watched();
  }

  _watched() {
    return this._watchedAt !== null && this._now() - this._watchedAt < WATCHED_MS;
  }

  /** Switches updating by itself on or off. */
  setAuto({ on = false, hour = null } = {}) {
    if (!this._board.auto) throw new Error('This board is not updated by itself.');
    this._board.auto.write({ on: on === true, hour: Number.isInteger(hour) && hour >= 0 && hour < 24 ? hour : null, failed: null });
    this._autoLookedAt = null;
    this._autoWait = AUTO_LOOK_MS;
    this._log(`firmware: updating by itself is ${on === true ? `on, ${hour === null ? 'as soon as possible' : `at ${hour}:00`}` : 'off'}`);
    return this.status();
  }

  /** Tells of a newer version, once per version; looks once a day, when it is the moment. */
  async _tellNews() {
    const { news } = this._board;
    const host = this._board.host();
    if (!news || !host || this._watched() || asking.has(host) || uploading.has(host)) return;
    const { at, version: told = null } = news.read() || {};
    const since = (moment) => (Number.isFinite(moment) && moment <= this._now() ? this._now() - moment : Infinity);
    if (since(at) < NEWS_LOOK_MS || since(this._newsTriedAt) < AUTO_LOOK_MS) return;
    try {
      this._board.ready();
      this._board.auto.quiet();
    } catch (error) {
      return;
    }
    this._ticking = true;
    asking.add(host);
    this._newsTriedAt = this._now();
    try {
      const { state, latest } = (await this._look()).shown;
      // Looking takes a moment, in which the user may have changed something.
      if (this.busy || this._auto().on || this._board.host() !== host) return;
      const isNews = state === 'newer' && (!release(told) || compare(release(latest), release(told)) > 0);
      // Kept first: what fails to be told is not told again and again.
      news.write({ at: this._now(), version: isNews ? latest : told });
      if (!isNews) return;
      this._log(`firmware: telling of ${latest}`);
      await news.tell(latest);
    } catch (error) {
      this._log('firmware: could not look for news:', (error && error.message) || error);
    } finally {
      asking.delete(host);
      this._ticking = false;
    }
  }

  /** Called every few minutes: looks and installs when the user wants that, and it is the moment. */
  async tick() {
    if (!this._board.auto || this.busy || this._ticking) return;
    if (!this._auto().on) {
      await this._tellNews();
      return;
    }
    if (!this._autoNow()) return;
    if (this._autoLookedAt !== null && this._now() - this._autoLookedAt < this._autoWait) return;
    this._ticking = true;
    try {
      const auto = this._auto();
      try {
        this._board.ready();
        this._board.auto.quiet();
      } catch (error) {
        return;
      }
      this._autoLookedAt = this._now();
      const found = await this._look();
      const version = found.shown.latest;
      const failures = auto.failed && auto.failed.version === version ? auto.failed.count : 0;
      if (found.shown.state !== 'newer' || failures >= AUTO_TRIES) {
        this._autoWait = AUTO_LOOK_MS;
        return;
      }
      // Looking takes a moment, in which the user may have changed something.
      if (this.busy || !this._autoNow()) return;
      this._board.auto.quiet();
      this._log(`firmware: installing ${version} by itself`);
      this._found = { ...found, at: this._now() };
      this.start({ auto });
      const job = this._job;
      await this._running;
      if (!AUTO_LATER.has(job.code)) this._autoWait = AUTO_LOOK_MS;
      if (job.phase === 'done') {
        await this._board.auto.done(version);
      } else if (AUTO_SOON.has(job.code)) {
        this._autoLookedAt = null;
      } else if (AUTO_LATER.has(job.code)) {
        this._later();
      } else {
        this._board.auto.write({ ...this._auto(), failed: { version, count: failures + 1 } });
      }
    } catch (error) {
      if (AUTO_LATER.has(error && error.code)) this._later();
      this._log('firmware: not updated by itself:', (error && error.message) || error);
    } finally {
      this._ticking = false;
    }
  }

  _later() {
    this._autoWait = Math.min(this._autoWait * 2, AUTO_WAIT_MAX_MS);
  }

  /** Looks at the board and the page. Throws, worded, when one of them does not answer. */
  async look() {
    if (this.busy) return this.status();
    this._job = null;
    try {
      this._found = { ...await this._look(), at: this._now() };
    } catch (error) {
      this._found = null;
      this._log('firmware: could not look for an update:', (error && error.message) || error);
      throw new Error(this._failure(error));
    }
    const { shown } = this._found;
    this._log(`firmware: installed ${shown.installed || '?'}, published ${shown.latest || '?'}: ${shown.state}`);
    return this.status();
  }

  async _look() {
    const info = await this._board.info().catch((error) => { throw coded((error && error.message) || 'offline', 'OFFLINE'); });
    const installed = text(info && info.projectVersion) || null;
    const no = refusal(info, PROXY_PROJECT);
    if (no) return { shown: { state: no, installed, latest: null, notes: [] } };
    const family = chipOf(info.model);

    const manifestUrl = `${PROXY_PAGE}firmware/manifest.json`;
    const image = imageOf(await this._json(manifestUrl), family, manifestUrl);
    const order = compare(release(image.version), release(installed));
    const state = order > 0 ? 'newer' : (order < 0 ? 'ahead' : 'same');

    // The newest version, and under it the earlier ones the page has kept.
    const language = this._homey.i18n.getLanguage();
    const [kept, changelog] = await Promise.all([
      this._kept(family, image.version),
      this._json(`${PROXY_PAGE}changelog.json`).catch((error) => { this._log('firmware: no changelog:', error.message); return {}; }),
    ]);
    const listed = state === 'ahead' ? [image, ...kept] : kept;
    const earlier = listed.map(({ version }) => ({
      version,
      text: noteOf(changelog, version, language),
      installed: compare(release(version), release(installed)) === 0,
      older: compare(release(version), release(installed)) < 0,
    }));
    const newest = { version: image.version, text: noteOf(changelog, image.version, language) };
    const notes = state === 'newer'
      ? notesFromJson(changelog, installed, image.version, language).filter((note) => !earlier.some((e) => e.version === note.version))
      : [newest].filter((note) => state === 'same' && note.text);
    return {
      images: [image, ...kept], family, shown: { state, installed, latest: image.version, notes, earlier },
    };
  }

  /** The images of the earlier versions on the proxy's page, the newest first. What is not there is not offered. */
  async _kept(family, latest) {
    const without = (what) => (error) => { this._log(`firmware: ${what}:`, error.message); return null; };
    const list = await this._json(`${PROXY_PAGE}firmware/versions.json`).catch(without('no earlier versions'));
    const versions = (list && Array.isArray(list.versions) ? list.versions : []).map(text)
      .filter((version) => /^\d/.test(version) && release(version) && compare(release(version), release(latest)) < 0)
      .sort((a, b) => compare(release(b), release(a)))
      .slice(0, MAX_EARLIER);
    const images = await Promise.all(versions.map(async (version) => {
      const url = `${PROXY_PAGE}firmware/${version}/manifest.json`;
      const image = imageOf(await this._json(url), family, url);
      if (image.version !== version) throw coded(`${url} is of version ${image.version}`, 'NOT_PUBLISHED');
      return image;
    }).map((image, index) => image.catch(without(`version ${versions[index]} left out`))));
    return images.filter(Boolean);
  }

  async _json(url) {
    const body = await this._fetch(url);
    try {
      return JSON.parse(body.toString('utf8'));
    } catch (error) {
      throw coded(`${url}: ${error.message}`, 'DOWNLOAD');
    }
  }

  /**
   * Starts the update the last look found: a newer version, or the same one again. With a
   * version: one of the earlier ones that look listed. The work goes on by itself, also
   * when the view is closed; status() tells how far it is.
   */
  start({ version = null, auto = null } = {}) {
    if (this.busy) {
      if (!version || version === this._job.version) return this.status();
      throw new Error(this._failure(coded('busy', 'BUSY')));
    }
    const found = this._recent();
    const offered = found && (version ? (found.shown.earlier || []).some((e) => e.version === version) : ['newer', 'same'].includes(found.shown.state));
    const image = offered ? (found.images || []).find((i) => i.version === (version || found.shown.latest)) : null;
    if (!image) throw new Error(translate(this._homey, 'repair.firmware.fail_look_first'));
    const job = {
      running: true, phase: 'download', percent: 0, version: image.version, message: null, auto,
    };
    try {
      if (uploading.has(this._board.host())) throw coded('busy', 'BUSY');
      this._board.ready();
    } catch (error) {
      throw new Error(this._failure(error));
    }
    if (this._board.auto && this._auto().on && compare(release(image.version), release(found.shown.installed)) < 0) {
      this._board.auto.write({ ...this._auto(), on: false });
      this._log('firmware: going back, so updating by itself is off');
    }
    // Left on purpose: no news any more.
    if (this._board.news && compare(release(image.version), release(found.shown.installed)) < 0) {
      this._board.news.write({ ...this._board.news.read(), version: found.shown.latest });
    }
    this._job = job;
    this._running = this._work(job, { ...found, image }, this._board.host())
      .then(() => { job.phase = 'done'; this._log(`firmware: the board runs ${job.version}`); })
      .catch((error) => {
        job.code = (error && error.code) || null;
        // Switched off or set to another hour meanwhile: nothing to show.
        if (job.code === 'STOPPED') this._job = null;
        job.phase = 'failed';
        job.message = this._failure(error);
        this._log('firmware: the update failed:', (error && error.code) || '', (error && error.message) || error);
      })
      .then(() => { job.running = false; this._found = null; });
    return this.status();
  }

  async _work(job, found, host) {
    const step = (phase) => { job.phase = phase; job.percent = 0; };
    uploading.add(host);
    let held = false;
    try {
      this._log(`firmware: fetching ${found.image.url}`);
      const image = await this._fetch(found.image.url, { maxBytes: MAX_IMAGE_BYTES, timeoutMs: 30000, onProgress: (part) => { job.percent = Math.round(part * 100); } });
      checkImage(image, found.image, found.family);
      // Fetching takes a while: somebody may have sat down meanwhile.
      this._board.ready();
      if (job.auto) {
        const { on, hour } = this._auto();
        if (!on || hour !== job.auto.hour) throw coded('no longer wanted', 'STOPPED');
        this._board.auto.quiet();
      }
      held = true;
      await this._board.hold(true);
      step('send');
      this._log(`firmware: sending ${image.length} bytes to ${host}`);
      let uncertain = null;
      await this._send({ host, image, onProgress: (part) => { job.percent = Math.round(part * 100); } })
        .catch((error) => { if (error.code !== 'OTA_UNCERTAIN') throw error; uncertain = error; });
      step('restart');
      this._log(uncertain ? `firmware: ${uncertain.message}; waiting to see what the board runs` : 'firmware: sent, the board restarts');
      const info = await this._board.back(RESTART_MS).catch((error) => { throw coded((error && error.message) || 'not back', 'NOT_BACK'); });
      if (text(info && info.projectVersion) !== found.image.version) throw coded(`the board runs ${text(info && info.projectVersion)}`, 'NOT_UPDATED');
    } finally {
      uploading.delete(host);
      if (held) await Promise.resolve(this._board.hold(false)).catch((error) => this._log('firmware: could not take the board up again:', error.message));
    }
  }
}

module.exports = {
  FirmwareUpdater, isUpdating: (host) => uploading.has(host), PROXY_PAGE, PROXY_PROJECT,
  chipOf, release, compare, refusal, imageOf, checkImage, notesFromJson,
};
