'use strict';

const LEGACY_ACTIONS = ['open','snapshot','click','fill','press','reload','back','forward','screenshot','console','network','status'];
const string = maxLength => ({ type: 'string', maxLength });
const integer = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const number = (minimum, maximum) => ({ type: 'number', minimum, maximum });
const choice = (...values) => ({ type: 'string', enum: values });
const boolean = { type: 'boolean' };
const URL = string(8192);
const ref = { ...string(96), pattern: '^e[0-9]+$' };
const id = { ...string(64), pattern: '^[a-zA-Z0-9_-]+$' };
const position = number(0, 8192);
const delta = number(-30000, 30000);
const original = {
  open: { url: URL },
  click: { ref },
  fill: { ref, text: string(16384) },
  press: { key: string(80) },
  console: { limit: integer(1, 100) },
  network: { limit: integer(1, 100) },
};
const modifiers = choice('Alt','Control','Meta','Shift');
const keyList = { type: 'array', items: modifiers, maxItems: 4 };
const configure = {
  mouse: { fields: { ref, x: position, y: position, button: choice('left','right','middle'), count: integer(1,2) } },
  hover: { fields: { ref, x: position, y: position } },
  scroll: { fields: { ref, x: position, y: position, dx: delta, dy: delta } },
  drag: { fields: { x: position, y: position, toX: position, toY: position }, required: ['x','y','toX','toY'] },
  key: { fields: { key: string(30), modifiers: keyList }, required: ['key'] },
  select: { fields: { ref, value: string(1000) }, required: ['ref','value'] },
  wait: { fields: { condition: choice('idle','visible','text','url'), selector: string(1000), text: string(1000),
    timeoutMs: integer(50,10000) }, required: ['condition'] },
  dialog: { fields: { accept: boolean, text: string(1000) }, required: ['accept'] },
  evaluate: { fields: { expression: string(16000) }, required: ['expression'] },
  viewport: { fields: { width: integer(320,4096), height: integer(240,2160) }, required: ['width','height'] },
  zoom: { fields: { level: number(0.25,3) }, required: ['level'] },
  appearance: { fields: { theme: choice('default','dark','light') }, required: ['theme'] },
  upload: { fields: { ref }, required: ['ref'] },
  download: { fields: { url: URL }, required: ['url'] },
  recording: { fields: { state: choice('start','stop') }, required: ['state'] },
};

function object(properties, required = []) {
  return { type: 'object', properties, required, additionalProperties: false };
}
function runtimeSchema(action) {
  if (action === 'act') return object({
    tabId: id,
    operation: { anyOf: Object.entries(configure).map(([name, { fields, required = [] }]) =>
      object({ name: choice(name), ...fields }, ['name', ...required])) },
  }, ['operation']);
  if (action === 'create_tab') return object({ profileId: id, activate: boolean });
  if (action === 'open') return object({ url: URL, tabId: id, profileId: id }, ['url']);
  const properties = action === 'navigate' ? { url: URL } : original[action] || {};
  const required = ['navigate','click','fill','press'].includes(action) ? Object.keys(properties) : [];
  return object({ ...properties, tabId: id }, required);
}

const RUNTIME_ACTIONS = [...LEGACY_ACTIONS, 'create_tab','list_tabs','switch_tab','close_tab','navigate','act'];
function valid(value, schema) {
  if (schema.anyOf) return schema.anyOf.some(branch => valid(value, branch));
  if (schema.type === 'object') {
    return value && typeof value === 'object' && !Array.isArray(value)
      && schema.required.every(key => Object.hasOwn(value, key))
      && Object.entries(value).every(([key, sub]) =>
        Object.hasOwn(schema.properties, key) && valid(sub, schema.properties[key]));
  }
  if (schema.type === 'array') return Array.isArray(value) && value.length <= schema.maxItems
    && value.every(item => valid(item, schema.items));
  if (schema.type === 'string') return typeof value === 'string'
    && (schema.enum ? schema.enum.includes(value) : value.length <= schema.maxLength && (!schema.pattern || new RegExp(schema.pattern).test(value)));
  if (schema.type === 'boolean') return typeof value === 'boolean';
  return (schema.type === 'integer' ? Number.isInteger(value) : Number.isFinite(value)) && value >= schema.minimum && value <= schema.maximum;
}
function validRuntimeAction(action, args) {
  return RUNTIME_ACTIONS.includes(action) && valid(args, runtimeSchema(action));
}

module.exports = { RUNTIME_ACTIONS, runtimeSchema, validRuntimeAction };
