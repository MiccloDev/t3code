import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

export interface Build3DEdit {
  readonly oldString: string;
  readonly newString: string;
  readonly replaceAll?: boolean | undefined;
}

export class Build3DEditError extends Schema.TaggedError<Build3DEditError>()("Build3DEditError", {
  /** 1-based, as an agent counts the edits it sent. */
  position: Schema.Int,
  editCount: Schema.Int,
  matchLines: Schema.Array(Schema.Int),
}) {
  override get message(): string {
    const edit = `Edit ${this.position} of ${this.editCount} does not fit, so none was applied`;
    return this.matchLines.length === 0
      ? `${edit}: its oldString is not in the build. Copy it exactly, with its spaces and line breaks. To read the current source, call build3d_preview with no arguments.`
      : `${edit}: its oldString is in ${this.matchLines.length} places (lines ${this.matchLines.join(", ")}). Include more of the text around it, or set replaceAll.`;
  }
}

const withUnixLines = (text: string) => text.replaceAll("\r\n", "\n");

/** Applies every edit or none. Each must fit the text the ones before it leave. */
export function applyBuild3DEdits(
  source: string,
  edits: ReadonlyArray<Build3DEdit>,
): Result.Result<string, Build3DEditError> {
  let text = source;
  for (const [index, edit] of edits.entries()) {
    const pieces = text.split(withUnixLines(edit.oldString));
    if (pieces.length === 1 || (pieces.length > 2 && !edit.replaceAll)) {
      let line = 1;
      const matchLines = pieces.slice(0, -1).map((piece) => {
        const start = line + piece.split("\n").length - 1;
        line = start + withUnixLines(edit.oldString).split("\n").length - 1;
        return start;
      });
      return Result.fail(
        new Build3DEditError({ position: index + 1, editCount: edits.length, matchLines }),
      );
    }
    text = pieces.join(withUnixLines(edit.newString));
  }
  return Result.succeed(text);
}
