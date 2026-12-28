import quickJsVariant from "@jitl/quickjs-wasmfile-release-sync";
import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSSyncVariant,
} from "quickjs-emscripten-core";

/** A host class whose instances scripts may hold. All of its prototype methods are callable. */
export type CadHandleClass = abstract new (...args: never[]) => object;

type HostFunction = (this: unknown, ...args: unknown[]) => unknown;

// The package's types describe its CommonJS build, where the variant is one level deeper.
const VARIANT = quickJsVariant as unknown as QuickJSSyncVariant;
const SCRIPT_FILE = "t3-cad.js";
const MEMORY_LIMIT_BYTES = 64 * 1024 * 1024;
// Browser workers get a 500 KB stack. More than this lets script recursion overflow it.
const STACK_LIMIT_BYTES = 128 * 1024;
const MAX_CAD_CALLS = 100_000;
// QuickJS polls every 10,000 loop iterations or calls. Counting polls instead of reading a clock
// makes a script pass or fail the same way on every machine.
const MAX_INTERRUPT_POLLS = 5_000;

// Runs inside QuickJS, before the script. Solids and sketches become empty objects whose methods
// forward to the host, so the script never holds anything but a number naming the real one.
const GUEST_RUNTIME = `(function (hostCall, shapeJson) {
  "use strict";
  const { parse, stringify } = JSON;
  const shape = parse(shapeJson);
  const ids = new WeakMap();
  const handles = new Map();
  const encode = (value) =>
    stringify(value, (key, v) => {
      if (v === undefined) return { $undefined: true };
      if (typeof v === "number" && !Number.isFinite(v)) return { $number: String(v) };
      if (typeof v !== "object" || v === null) return v;
      const id = ids.get(v);
      return id === undefined ? v : { $handle: id };
    });
  const decode = (json) =>
    parse(json, (key, v) => {
      if (typeof v !== "object" || v === null) return v;
      if (v.$undefined) return undefined;
      if (v.$number) return Number(v.$number);
      if (v.$handle === undefined) return v;
      let handle = handles.get(v.$handle);
      if (!handle) {
        handle = Object.create(prototypes[v.$class]);
        handles.set(v.$handle, handle);
        ids.set(handle, v.$handle);
      }
      return handle;
    });
  const invoke = (target, name, args) => {
    // A function argument (cad.sketch().hole) draws on a new sketch, which takes its place.
    const values = args.map((arg) => {
      if (typeof arg !== "function") return arg;
      const sketch = cad.sketch();
      arg(sketch);
      return sketch;
    });
    const reply = decode(hostCall(encode([target, name, values])));
    if (reply.error !== undefined) throw new Error(reply.error);
    return reply.value;
  };
  const prototypes = shape.methods.map((names) => {
    const prototype = {};
    for (const name of names) {
      prototype[name] = function (...args) {
        return invoke(this, name, args);
      };
    }
    return prototype;
  });
  const cad = {};
  for (const path of shape.functions) {
    const [group, name] = path.split(".");
    const forward = (...args) => invoke(null, path, args);
    if (name) (cad[group] ??= {})[name] = forward;
    else cad[group] = forward;
  }
  const parts = [];
  const about = {};
  // Returns the part itself, so that a later statement can still cut into its solid.
  cad.part = (part) => {
    if (!ids.has(part?.solid)) throw new Error("cad.part needs a solid made with cad.*.");
    parts.push(part);
    return part;
  };
  cad.describe = (description) => {
    Object.assign(about, description);
  };
  const ignore = () => {};
  globalThis.console = { log: ignore, info: ignore, warn: ignore, error: ignore, debug: ignore };
  return (script) => {
    const returned = script(cad);
    if (parts.length === 0 && !Object.keys(about).length) return encode({ output: returned });
    // Nothing after a return runs, so statements added to such a script would be lost.
    if (returned !== undefined) {
      throw new Error(
        "A script with cad.part or cad.describe must not return anything. Delete the return.",
      );
    }
    const { title, summary, fabrication, ...build } = about;
    return encode({ output: { title, summary, fabrication, parts, build }, isPlaced: true });
  };
})`;

export interface CadScriptRun {
  /** The build a script returns, or the one it puts together with cad.part and cad.describe. */
  readonly output: unknown;
  /** Whether cad.part placed the parts: attached ones too stand where they are in the whole. */
  readonly isPlaced: boolean;
  /** Equal numbers, also from an earlier run, mean equal shapes. */
  readonly shapeIdOf: (handle: object) => number | undefined;
}

let lastShapeId = 0;
let shapeIdsOfLastRun: ReadonlyMap<string, number> = new Map();

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Names the script line an error came from, since engine messages alone rarely locate it. */
function describeScriptError(thrown: unknown, source: string): Error {
  if (!isRecord(thrown)) return new Error(`The script threw: ${String(thrown)}`);
  const prefix =
    typeof thrown.name === "string" && thrown.name !== "Error" ? `${thrown.name}: ` : "";
  const lineNumber = Number(new RegExp(`${SCRIPT_FILE}:(\\d+)`).exec(String(thrown.stack))?.[1]);
  const line = source.split("\n")[lineNumber - 1]?.trim().slice(0, 120);
  return new Error(
    `${prefix}${String(thrown.message)}${line ? ` (line ${lineNumber}: ${line})` : ""}`,
  );
}

/**
 * Runs an agent-written CAD script in its own JavaScript engine. Only JSON text crosses between the
 * engines, so nothing the script receives leads back to host objects. One built-in call can loop for
 * hours without a poll (sorting a huge sparse array), so run this where it can be killed.
 */
export async function runCadScript(
  source: string,
  options: {
    /** Functions, or groups of functions one level deep (`cad.lib.usbcPort`). */
    readonly api: Readonly<Record<string, unknown>>;
    readonly handleClasses: ReadonlyArray<CadHandleClass>;
    /** Browsers compile the engine themselves; Node finds it in its package. */
    readonly loadEngine?: (() => Promise<WebAssembly.Module>) | undefined;
  },
): Promise<CadScriptRun> {
  const functions = new Map<string, HostFunction>();
  for (const [name, member] of Object.entries(options.api)) {
    if (typeof member === "function") functions.set(name, member as HostFunction);
    if (!isRecord(member)) continue;
    for (const [child, fn] of Object.entries(member)) {
      functions.set(`${name}.${child}`, fn as HostFunction);
    }
  }
  const classes = options.handleClasses.map((type) => ({
    type,
    methods: new Map(
      Object.entries(Object.getOwnPropertyDescriptors(type.prototype as object))
        .filter(([name, { value }]) => name !== "constructor" && typeof value === "function")
        .map(([name, { value }]) => [name, value as HostFunction] as const),
    ),
  }));

  const handles = new Map<unknown, object>();
  const handleIds = new Map<object, number>();
  const encode = (value: unknown): string =>
    JSON.stringify(value, (_key, v: unknown) => {
      if (v === undefined) return { $undefined: true };
      if (typeof v === "number" && !Number.isFinite(v)) return { $number: String(v) };
      if (typeof v !== "object" || v === null || Array.isArray(v)) return v;
      const classIndex = classes.findIndex(({ type }) => v instanceof type);
      if (classIndex < 0) {
        if (Object.getPrototypeOf(v) === Object.prototype) return v;
        throw new TypeError("The CAD API returned a value that scripts may not hold.");
      }
      const id = handleIds.get(v) ?? handles.size;
      handles.set(id, v);
      handleIds.set(v, id);
      return { $handle: id, $class: classIndex };
    });
  const decode = (json: string): unknown =>
    JSON.parse(json, (_key, v: unknown) => {
      if (!isRecord(v)) return v;
      if (v.$undefined) return undefined;
      if (v.$number) return Number(v.$number);
      return v.$handle === undefined ? v : handles.get(v.$handle);
    });

  // A CAD function works from its arguments alone, so the calls that made a shape, all the way down
  // to plain numbers, tell whether two shapes are equal without building either.
  const shapeIds = new Map<string, number>();
  const shapeIdByHandle: number[] = [];
  const shapeIdFor = (madeBy: string): number => {
    const id = shapeIds.get(madeBy) ?? shapeIdsOfLastRun.get(madeBy) ?? (lastShapeId += 1);
    shapeIds.set(madeBy, id);
    return id;
  };

  let calls = 0;
  let polls = 0;
  let stopped: Error | null = null;
  const hostCall = (request: string): string => {
    try {
      calls += 1;
      if (calls > MAX_CAD_CALLS) {
        stopped ??= new Error(`The script made more than ${MAX_CAD_CALLS} calls to the CAD API.`);
      }
      if (stopped) throw stopped;
      const [target, name, args] = decode(request) as [unknown, string, unknown];
      const fn = target
        ? classes.find(({ type }) => target instanceof type)?.methods.get(name)
        : functions.get(name);
      if (!fn || !Array.isArray(args)) throw new TypeError(`cad.${name} is not a CAD function.`);
      if (request.includes('{"$number":"NaN"}')) {
        throw new TypeError(`${name} was given NaN: something it uses is undefined or misspelled.`);
      }
      const madeBy = request.replace(
        /\{"\$handle":(\d+)\}/g,
        (_, id: string) => `<${shapeIdByHandle[Number(id)]}>`,
      );
      const value = fn.apply(target, args);
      const known = handles.size;
      const reply = encode({ value });
      for (let id = known; id < handles.size; id += 1) {
        shapeIdByHandle[id] = shapeIdFor(`${madeBy}${id - known}`);
      }
      // Sketches are drawn on in place.
      if (target && value === target) {
        shapeIdByHandle[handleIds.get(target)!] = shapeIdFor(madeBy);
      }
      return reply;
    } catch (error) {
      // A kernel that trapped has a corrupt heap, so nothing the script does next is reliable.
      if (error instanceof Error && error.name === "RuntimeError") {
        stopped ??= new Error(
          "The geometry kernel crashed. A shape is probably far too large or too detailed.",
        );
      }
      // OpenCASCADE throws opaque C++ exceptions.
      const message =
        error instanceof Error ? error.message : "The geometry kernel could not build this shape.";
      return encode({ error: message });
    }
  };

  // Each run gets its own engine: a script that manages to corrupt one cannot affect the next, and
  // dropping it frees everything the script allocated.
  const engine = await newQuickJSWASMModuleFromVariant(
    options.loadEngine ? newVariant(VARIANT, { wasmModule: options.loadEngine }) : VARIANT,
  );
  const runtime = engine.newRuntime();
  runtime.setMemoryLimit(MEMORY_LIMIT_BYTES);
  runtime.setMaxStackSize(STACK_LIMIT_BYTES);
  runtime.setInterruptHandler(() => {
    polls += 1;
    if (polls > MAX_INTERRUPT_POLLS) {
      stopped ??= new Error("The script ran for too long. Check it for a loop that never ends.");
    }
    return stopped !== null;
  });
  const vm = runtime.newContext();
  const unwrap = (result: ReturnType<QuickJSContext["evalCode"]>): QuickJSHandle => {
    if (stopped) throw stopped;
    if (result.error) throw describeScriptError(vm.dump(result.error), source);
    return result.value;
  };

  const run = unwrap(
    vm.callFunction(
      unwrap(vm.evalCode(GUEST_RUNTIME, "t3-cad-runtime.js")),
      vm.undefined,
      vm.newFunction("hostCall", (request) => vm.newString(hostCall(vm.getString(request)))),
      vm.newString(
        JSON.stringify({
          functions: [...functions.keys()],
          methods: classes.map(({ methods }) => [...methods.keys()]),
        }),
      ),
    ),
  );
  // The wrapper stays on the script's first line so reported line numbers match the source.
  const script = unwrap(vm.evalCode(`(function (cad) {"use strict";${source}\n})`, SCRIPT_FILE));
  const { output, isPlaced = false } = decode(
    vm.getString(unwrap(vm.callFunction(run, vm.undefined, script))),
  ) as { readonly output: unknown; readonly isPlaced?: boolean };
  shapeIdsOfLastRun = shapeIds;
  return {
    output,
    isPlaced,
    shapeIdOf: (handle) => shapeIdByHandle[handleIds.get(handle) ?? -1],
  };
}
