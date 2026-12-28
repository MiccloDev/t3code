import { assert, describe, it } from "@effect/vitest";
import * as Result from "effect/Result";

import { applyBuild3DEdits } from "./build3dEdits.ts";

const source = [
  "const wall = 2;",
  "const lid = cad.box([40, wall, 30]);",
  "const base = cad.box([40, 20, 30]);",
  "return { parts: [lid, base] };",
].join("\n");

const rejection = (...edits: Parameters<typeof applyBuild3DEdits>[1]) =>
  Result.getOrThrow(Result.flip(applyBuild3DEdits(source, edits))).message;

describe("applyBuild3DEdits", () => {
  it("applies edits in order, each to the result of the one before", () => {
    const edited = applyBuild3DEdits(source, [
      { oldString: "const wall = 2;", newString: "const wall = 3;\r\nconst cost = '$&';" },
      { oldString: "wall = 3;\nconst cost", newString: "wall = 3;\n\nconst cost" },
      { oldString: "[40, ", newString: "[44, ", replaceAll: true },
    ]);
    assert.strictEqual(
      Result.getOrThrow(edited),
      [
        "const wall = 3;",
        "",
        "const cost = '$&';",
        "const lid = cad.box([44, wall, 30]);",
        "const base = cad.box([44, 20, 30]);",
        "return { parts: [lid, base] };",
      ].join("\n"),
    );
  });

  it("names the edit that does not fit and says how to fix it", () => {
    const missing = rejection(
      { oldString: "const wall = 2;", newString: "const wall = 3;" },
      { oldString: "const wall = 2;", newString: "const wall = 4;" },
    );
    assert.include(missing, "Edit 2 of 2");
    assert.include(missing, "is not in the build");

    const ambiguous = rejection({ oldString: "cad.box([40, ", newString: "cad.box([44, " });
    assert.include(ambiguous, "2 places (lines 2, 3)");
    assert.include(ambiguous, "replaceAll");
  });
});
