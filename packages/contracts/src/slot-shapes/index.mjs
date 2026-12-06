// Loads, checks and compiles slot shapes. Pure: no plugin code is read or run.
import fs from 'node:fs';
import AjvModule from 'ajv/dist/2020.js';
import { stepReferences } from './cases.mjs';
import { fieldsToSchema } from './fields.mjs';

const Ajv2020 = AjvModule.default ?? AjvModule;
const readJson = (relative) => JSON.parse(fs.readFileSync(new URL(relative, import.meta.url), 'utf8'));
const SHAPES_DIR = new URL('../../slot-shapes/', import.meta.url);

export const SHAPE_FORMAT = 1;
export const SHAPE_SCHEMA = readJson('../../schemas/slot-shape.schema.json');
const ERROR_CODES = new Set(readJson('../../error-codes.json').codes.map((entry) => entry.code));
const EVENT_NAMES = new Set(readJson('../../event-catalog.json').events.map((entry) => entry.name));
const REGISTRY = readJson('../../slots.json');
const validateFile = new Ajv2020({ strict: true, allErrors: true, $data: false }).compile(SHAPE_SCHEMA);

let cache = null;
export function listShapes() {
  cache ??= fs.existsSync(SHAPES_DIR)
    ? fs
        .readdirSync(SHAPES_DIR)
        .filter((name) => name.endsWith('.json'))
        .sort()
        .map((name) => JSON.parse(fs.readFileSync(new URL(name, SHAPES_DIR), 'utf8')))
    : [];
  return cache;
}
export const getShape = (slot) => listShapes().find((shape) => shape.slot === slot) ?? null;

// The example of a handler: its example field, or else its first case step that expects an output and holds no
// $step reference (a derived output shows only the checked fields). Null when there is none.
export function exampleOf(shape, handler) {
  if (handler.example) return handler.example;
  for (const kase of shape.cases)
    for (const step of kase.steps)
      if (
        step.handler === handler.name &&
        step.expect.output !== undefined &&
        stepReferences([step.input, step.expect]).length === 0
      )
        return { input: step.input, output: step.expect.output };
  return null;
}

function problemsOf(validate, value) {
  if (validate(value)) return [];
  return validate.errors.map((error) => {
    const where = error.instancePath === '' ? '$' : error.instancePath;
    if (error.keyword === 'required') return `${where}: missing "${error.params.missingProperty}"`;
    if (error.keyword === 'additionalProperties') return `${where}: unknown field "${error.params.additionalProperty}"`;
    return `${where}: ${error.message}`;
  });
}

export function compileShape(shape) {
  const ajv = new Ajv2020({ strict: true, allErrors: true, $data: false });
  const handlers = new Map();
  for (const handler of shape.handlers) {
    const input = ajv.compile(fieldsToSchema(handler.input, 'input'));
    const output = ajv.compile(fieldsToSchema(handler.output, 'output'));
    handlers.set(handler.name, {
      name: handler.name,
      inputProblems: (value) => problemsOf(input, value),
      outputProblems: (value) => problemsOf(output, value),
    });
  }
  return {
    slot: shape.slot,
    names: shape.handlers.map((handler) => handler.name),
    handler: (name) => handlers.get(name) ?? null,
  };
}

// Returns a list of problems; an empty list means the shape is valid. Every problem starts with the slot name.
export function checkShape(shape, { slots = REGISTRY.slots } = {}) {
  if (!validateFile(shape))
    return validateFile.errors.map((error) => `shape file ${error.instancePath || '$'}: ${error.message}`);
  const where = shape.slot;
  const out = [];
  const slot = slots.find((item) => item.name === shape.slot);
  if (!slot) return [`${where}: the slot is not in the registry`];
  if (slot.contract_version !== shape.contract_version)
    out.push(`${where}: contract_version ${shape.contract_version} differs from the registry ${slot.contract_version}`);
  const names = shape.handlers.map((handler) => handler.name);
  if (new Set(names).size !== names.length) out.push(`${where}: handler names are not unique`);
  let compiled;
  try {
    compiled = compileShape(shape);
  } catch (error) {
    return [...out, `${where}: ${error.message}`];
  }
  for (const handler of shape.handlers) {
    const here = `${where}.${handler.name}`;
    const check = compiled.handler(handler.name);
    if (Object.keys(handler.output).every((key) => key.endsWith('?')))
      out.push(`${here}: the output needs at least one required field`);
    for (const code of handler.errors)
      if (!ERROR_CODES.has(code)) out.push(`${here}: error code "${code}" is not in the closed list`);
    if (exampleOf(shape, handler) === null) out.push(`${here}: has no example (add an example or a literal case step)`);
    if (handler.example) {
      for (const text of check.inputProblems(handler.example.input)) out.push(`${here}: example input ${text}`);
      for (const text of check.outputProblems(handler.example.output)) out.push(`${here}: example output ${text}`);
    }
  }
  for (const event of shape.events)
    if (!EVENT_NAMES.has(event)) out.push(`${where}: event "${event}" is not in the event catalog`);
  for (const name of shape.hand_cases ?? [])
    if (!names.includes(name)) out.push(`${where}: hand_cases names an unknown handler "${name}"`);

  const used = new Set(shape.hand_cases ?? []);
  const ids = new Set();
  for (const kase of shape.cases) {
    if (ids.has(kase.id)) out.push(`${where}.${kase.id}: case id is used twice`);
    ids.add(kase.id);
    const earlier = new Set();
    kase.steps.forEach((step, index) => {
      const here = `${where}.${kase.id}[${index}]`;
      const handler = shape.handlers.find((item) => item.name === step.handler);
      if (!handler) {
        out.push(`${here}: handler "${step.handler}" is not declared`);
        return;
      }
      used.add(step.handler);
      for (const reference of stepReferences([step.input, step.expect])) {
        const name = reference.split('.')[0];
        if (!earlier.has(name)) out.push(`${here}: $step "${reference}": no earlier step is named "${name}"`);
      }
      if (stepReferences(step.input).length === 0)
        for (const text of compiled.handler(step.handler).inputProblems(step.input)) out.push(`${here}: input ${text}`);
      const known = new Set(Object.keys(handler.output).map((key) => key.replace(/\?$/, '')));
      const branches = step.expect.any_of ?? [step.expect];
      let mayError = false;
      for (const branch of branches) {
        if (branch.error !== undefined) {
          mayError = true;
          if (!handler.errors.includes(branch.error))
            out.push(`${here}: error "${branch.error}" is not in the handler's error list`);
          continue;
        }
        const fields = branch.output ?? branch.not_output ?? {};
        for (const key of Object.keys(fields))
          if (!known.has(key)) out.push(`${here}: "${key}" is not an output field of ${step.handler}`);
      }
      if (mayError) {
        if (step.as !== undefined) out.push(`${here}: a step that expects an error cannot be named`);
      } else if (step.as !== undefined) {
        earlier.add(step.as);
      }
    });
  }
  for (const name of names) if (!used.has(name)) out.push(`${where}.${name}: is not exercised by any case`);
  return out;
}
