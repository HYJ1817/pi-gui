'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const preferenceRules = {
  linkTarget: value => ['system', 'workbench'].includes(value),
  autoShowAgent: value => typeof value === 'boolean',
  livePreviewAutoShow: value => typeof value === 'boolean',
  livePreviewDefaultExpanded: value => typeof value === 'boolean',
  livePreviewSize: value => ['small', 'medium', 'large'].includes(value),
  livePreviewRetainLastFrame: value => typeof value === 'boolean',
  livePreviewReopen: value => ['next-task', 'never'].includes(value),
};
const validPreference = (key, value) => typeof key === 'string'
  && Object.hasOwn(preferenceRules, key) && preferenceRules[key](value);

function createBrowserAccessStore(file) {
  let global = false;
  let projects = new Map();
  let preferences = { linkTarget: 'system', autoShowAgent: false, livePreviewAutoShow: true,
    livePreviewDefaultExpanded: true, livePreviewSize: 'medium', livePreviewRetainLastFrame: true, livePreviewReopen: 'next-task' };
  let available = true;
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved.version !== 1 || typeof saved.global !== 'boolean' || !saved.projects
      || typeof saved.projects !== 'object' || Array.isArray(saved.projects)) throw Error();
    const entries = Object.entries(saved.projects);
    if (entries.some(([key, value]) => !key || key.length > 128 || typeof value !== 'boolean')) throw Error();
    projects = new Map(entries);
    global = saved.global;
    for (const key of Object.keys(preferences)) {
      if (validPreference(key, saved.preferences?.[key])) preferences[key] = saved.preferences[key];
    }
  } catch (err) {
    if (err.code !== 'ENOENT') available = false;
  }
  function save(level, projectId, value) {
    if (!available) return { ok: false, code: 'settings_unavailable' };
    if (level === 'global' ? typeof value !== 'boolean'
      : level !== 'project' || typeof projectId !== 'string' || projectId.length < 1 || projectId.length > 128
        || (value !== null && typeof value !== 'boolean')) return { ok: false, code: 'invalid_request' };
    const nextGlobal = level === 'global' ? value : global;
    const nextProjects = new Map(projects);
    if (level === 'project') {
      if (value === null) nextProjects.delete(projectId);
      else nextProjects.set(projectId, value);
    }
    return commit(nextGlobal, nextProjects, preferences);
  }
  function commit(nextGlobal, nextProjects, nextPreferences) {
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(temp, JSON.stringify({ version: 1, global: nextGlobal, projects: Object.fromEntries(nextProjects), preferences: nextPreferences }), { flag: 'wx', mode: 0o600, flush: true });
      fs.renameSync(temp, file);
    } catch {
      return { ok: false, code: 'settings_save_failed' };
    } finally { try { fs.unlinkSync(temp); } catch {} }
    global = nextGlobal;
    projects = nextProjects;
    preferences = nextPreferences;
    return { ok: true };
  }
  function savePreference(key, value) {
    if (!available) return { ok: false, code: 'settings_unavailable' };
    if (!validPreference(key, value)) return { ok: false, code: 'invalid_request' };
    return commit(global, projects, { ...preferences, [key]: value });
  }
  return { save, savePreference, preferences: () => ({ ...preferences }), enabled: projectId => projects.get(projectId) ?? global,
    read: projectId => ({ available, global, project: projects.get(projectId) ?? null }) };
}
module.exports = { createBrowserAccessStore };
