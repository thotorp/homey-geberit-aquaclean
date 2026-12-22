'use strict';

// What a bridge session looks like, in words: the verdict at pairing ("is this node
// the bridge firmware at all?") and the summary block a bridge device logs after every
// connection. Pure functions over the session of lib/bridge-link.js and the result of
// matchEntities (lib/entity-map.js), so both can be tested without a bridge.

const { matchEntities } = require('./entity-map');

// The ESPHome project name of the firmware by barloew (packages/provisioning.yaml).
// Only the web-installer builds carry it; a hand-written YAML has no project name.
const BRIDGE_PROJECT = 'geberit.aquaclean';
// A node with this many recognized entities is the bridge firmware. Even before the
// bridge has met the toilet it lists far more (connection, model, counters, problem).
const PAIR_MIN_MATCHED = 5;

const text = (v) => String(v == null ? '' : v).trim();

/**
 * Pairing verdict for a probed node. Returns { ok, reason, matched, total, project,
 * report }; reason is null, 'proxy' (an ESPHome Bluetooth proxy, the other device type)
 * or 'not_bridge'.
 */
function assessBridge(session) {
  const info = (session && session.deviceInfo) || {};
  const entities = (session && session.entities) || [];
  const report = matchEntities(entities, session && session.devices);
  const project = text(info.projectName);
  const matched = report.bound.length;
  const ok = project.toLowerCase() === BRIDGE_PROJECT || matched >= PAIR_MIN_MATCHED;
  let reason = null;
  if (!ok) reason = Number(info.bluetoothProxyFeatureFlags) > 0 ? 'proxy' : 'not_bridge';
  return {
    ok, reason, matched, total: entities.length, project, report,
  };
}

const quote = (v) => JSON.stringify(text(v));

function chunks(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * The summary block of one session, as an array of log lines.
 *
 * session: { deviceInfo, devices, entities } from BridgeLink.
 * report: matchEntities(session.entities, session.devices).
 * caps: { has(cap) -> boolean, pruned: iterable of capability ids removed earlier }.
 */
function sessionSummary(session, report, caps = {}) {
  const info = session.deviceInfo || {};
  const has = typeof caps.has === 'function' ? caps.has : () => true;
  const pruned = new Set(caps.pruned || []);
  const deviceName = new Map(report.devices.map((d) => [d.deviceId, d]));
  const where = (entity) => {
    const id = Number((entity.config || {}).deviceId) || 0;
    if (!id) return 'ESP';
    const d = deviceName.get(id);
    return d && d.name ? d.name : `#${id}`;
  };
  const label = (entity) => `${entity.type} ${quote((entity.config || {}).name)}`;
  const byWhere = (items, entityOf) => {
    const groups = new Map();
    for (const item of items) {
      const key = where(entityOf(item));
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    return groups;
  };
  const lines = [];
  const list = (title, items, perLine = 6) => {
    for (const part of chunks(items, perLine)) lines.push(`  ${title}${part.join('; ')}`);
  };

  lines.push('---- bridge session summary ----');
  lines.push(`node: name=${quote(info.name)} friendly name=${quote(info.friendlyName)} mac=${text(info.macAddress) || '?'}`);
  lines.push(`firmware: project=${text(info.projectName) || '(none)'} version=${text(info.projectVersion) || '?'}, ESPHome ${text(info.esphomeVersion) || '?'}, compiled ${text(info.compilationTime) || '?'}, board ${text(info.model) || '?'}`);

  if (!report.devices.length) {
    lines.push(report.flat
      ? 'sub-devices: none, every entity is on the ESP itself (firmware built with sub_devices: false?)'
      : 'sub-devices: none listed');
  } else {
    lines.push(`sub-devices (${report.devices.length}):`);
    list('', report.devices.map((d) => {
      const group = d.group === null ? 'NOT RECOGNIZED' : d.group;
      const how = d.via === 'entities' ? ' (name unknown, recognized by its entities)' : '';
      return `#${d.deviceId} ${quote(d.name)} = ${group}${how}`;
    }), 3);
  }

  const perType = new Map();
  for (const entity of session.entities) perType.set(entity.type, (perType.get(entity.type) || 0) + 1);
  const types = [...perType].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([type, n]) => `${type} ${n}`).join(', ');
  lines.push(`entities listed: ${session.entities.length}${types ? ` (${types})` : ''}`);

  const english = report.bound.filter((b) => b.via === 'english');
  const entityBacked = report.bound.length + report.missing.length;
  lines.push(`matched: ${report.bound.length} of ${entityBacked} capabilities that take an entity (by the name table ${report.bound.length - english.length}, by English name or object_id ${english.length})`);
  for (const [device, items] of byWhere(report.bound, (b) => b.entity)) {
    list(`[${device}] `, items.map((b) => `${b.spec.cap} = ${label(b.entity)}${b.via === 'english' ? ' (english)' : ''}`), 4);
  }

  const restore = report.bound.filter((b) => !b.spec.flowOnly && !has(b.spec.cap));
  if (restore.length) {
    lines.push(`capabilities this device lacks whose entity is listed now, adding them (${restore.length}):`);
    list('', restore.map((b) => b.spec.cap));
  }

  // A Flow-only spec (the profile buttons, the remote control's button event) has an
  // entity and Flow cards but no capability, so nothing of it shows on the device.
  const idle = report.missing.filter((spec) => !spec.flowOnly && has(spec.cap));
  lines.push(`capabilities without an entity (${idle.length})${idle.length ? ', shown empty:' : ': none'}`);
  list('', idle.map((spec) => `${spec.cap} (${spec.bridgeKey})`));
  const flowOnly = report.missing.filter((spec) => spec.flowOnly);
  if (flowOnly.length) {
    lines.push(`Flow-only functions without an entity (${flowOnly.length}), their Flow cards fail:`);
    list('', flowOnly.map((spec) => spec.bridgeKey));
  }
  const gone = report.missing.filter((spec) => !spec.flowOnly && !has(spec.cap));
  if (gone.length) {
    lines.push(`capabilities removed from this device because the toilet has no entity for them (${gone.length}):`);
    list('', gone.map((spec) => `${spec.cap}${pruned.has(spec.cap) ? '' : ' (not by this app)'}`));
  }

  lines.push(`more than one candidate (${report.duplicates.length})${report.duplicates.length ? ', only the first is used:' : ': none'}`);
  for (const d of report.duplicates) {
    lines.push(`  ${d.spec.cap}: kept ${label(d.winner)} [${where(d.winner)}], ignored ${label(d.entity)} [${where(d.entity)}]`);
  }

  lines.push(`entities without a capability (${report.unmatched.length})${report.unmatched.length ? ':' : ': none'}`);
  for (const [device, items] of byWhere(report.unmatched, (u) => u.entity)) {
    list(`[${device}] `, items.map((u) => `${label(u.entity)}${u.reason === 'no spec' ? '' : ` (${u.reason})`}`), 6);
  }
  lines.push('---- end of bridge session summary ----');
  return lines;
}

module.exports = {
  BRIDGE_PROJECT, PAIR_MIN_MATCHED, assessBridge, sessionSummary,
};
