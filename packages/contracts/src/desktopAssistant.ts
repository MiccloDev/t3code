import * as Schema from "effect/Schema";

/** Cap obvious questions and requests for instruction even if a model suggests an action. */
export function windowIntent(input: string) {
  const text = input.trim().replace(/^(?:(?:can|could|would|will) you |please )+/i, "");
  if (/\b(?:do not|don['’]t|never) (?:click|type|act|interact|control|touch)\b/i.test(text))
    return "observe";
  if (
    /^(?:show me|guide me|walk me through|teach me|where|how (?:can|do|would|should|to)|which (?:button|menu|option)|point (?:out|to))\b/i.test(
      text,
    )
  )
    return "guide";
  if (
    /^(?:what|why|when|is|are|does|did|describe|explain|summari[sz]e|read|tell me what)\b/i.test(
      text,
    )
  )
    return "observe";
  return "auto";
}

export function miccloDiveGoal(text: string) {
  return /^micclodive(?:\s*[:,-]\s*|\s+)([\s\S]+)$/i.exec(text.trim())?.[1]?.trim();
}

export const WINDOW_TASK_LIMIT_MS = 180000;
const identifier = Schema.String.check(Schema.isMaxLength(200));
const coordinate = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 }));
export const WindowStep = Schema.Struct({
  action: Schema.Literals([
    "point",
    "click",
    "doubleClick",
    "scrollUp",
    "scrollDown",
    "type",
    "tab",
    "enter",
    "escape",
  ]),
  x: coordinate,
  y: coordinate,
  text: Schema.String.check(Schema.isMaxLength(160)),
  note: Schema.String.check(Schema.isMaxLength(500)),
});
export type WindowStep = typeof WindowStep.Type;

export const MAX_WINDOW_STEPS = 16;
const windowSteps = Schema.Array(WindowStep).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(MAX_WINDOW_STEPS),
);
const windowPoint = Schema.Struct({ x: coordinate, y: coordinate });
export type WindowPoint = typeof windowPoint.Type;

export function validWindowSteps(goal: string, steps: readonly WindowStep[]) {
  const intent = windowIntent(goal);
  if (intent === "observe" || !steps.length || steps.length > MAX_WINDOW_STEPS) return false;
  if (steps.some((s) => s.action === "point")) return steps.length === 1;
  if (intent === "guide") return false;
  return steps.every((step, index) => {
    if (step.action === "type")
      return (
        index === 0 &&
        !!step.text.trim() &&
        !/[\p{Cc}\p{Cf}]/u.test(step.text) &&
        /["“]([^"”]+)["”]/u.exec(goal)?.[1] === step.text
      );
    if (step.action === "scrollUp" || step.action === "scrollDown")
      return index === steps.length - 1;
    return true;
  });
}

export const WindowAssistantRequest = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("prepareTask"),
    goal: Schema.String.check(Schema.isMaxLength(2000)),
    model: identifier,
  }),
  Schema.Struct({
    kind: Schema.Literal("advance"),
    session: identifier,
    sequence: Schema.Int,
    step: WindowStep,
    width: Schema.Int,
    height: Schema.Int,
  }),
  Schema.Struct({
    kind: Schema.Literal("connect"),
    label: Schema.String.check(Schema.isMaxLength(2048)),
  }),
  Schema.Struct({ kind: Schema.Literals(["pause", "disconnect"]), session: identifier }),
  Schema.Struct({
    kind: Schema.Literal("propose"),
    session: identifier,
    steps: windowSteps,
    goal: Schema.String.check(Schema.isMaxLength(20000)),
    width: Schema.Int,
    height: Schema.Int,
  }),
  Schema.Struct({
    kind: Schema.Literal("approve"),
    session: identifier,
    proposal: identifier,
    points: Schema.optionalKey(
      Schema.Array(windowPoint).check(Schema.isMaxLength(MAX_WINDOW_STEPS)),
    ),
  }),
]);
export type WindowAssistantRequest = typeof WindowAssistantRequest.Type;

export const WindowAssistantResponse = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("ready"),
    session: Schema.String,
    control: Schema.Boolean,
    task: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    kind: Schema.Literal("step"),
    steps: windowSteps,
    proposal: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literals([
      "ok",
      "stopped",
      "offline",
      "invalid",
      "stale",
      "unavailable",
      "blocked",
      "failed",
    ]),
  }),
]);
export type WindowAssistantResponse = typeof WindowAssistantResponse.Type;
