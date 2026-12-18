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

const identifier = Schema.String.check(Schema.isMaxLength(200));
const coordinate = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 }));
export const WindowStep = Schema.Struct({
  action: Schema.Literals([
    "done",
    "wait",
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

export const WindowAssistantRequest = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("connect"),
    label: Schema.String.check(Schema.isMaxLength(2048)),
  }),
  Schema.Struct({ kind: Schema.Literals(["pause", "disconnect"]), session: identifier }),
  Schema.Struct({
    kind: Schema.Literal("propose"),
    session: identifier,
    step: WindowStep,
    goal: Schema.String.check(Schema.isMaxLength(20000)),
    width: Schema.Int,
    height: Schema.Int,
  }),
  Schema.Struct({
    kind: Schema.Literal("approve"),
    session: identifier,
    proposal: identifier,
    point: Schema.optionalKey(Schema.Struct({ x: coordinate, y: coordinate })),
  }),
]);
export type WindowAssistantRequest = typeof WindowAssistantRequest.Type;

export const WindowAssistantResponse = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("ready"),
    session: Schema.String,
    control: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("step"),
    step: WindowStep,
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
