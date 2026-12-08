import { assertEquals, assertThrows } from "@std/assert";
import { ConditionError, holds, normalise, stampWhere } from "./conditions.ts";

Deno.test("conditions: operators over observed values", () => {
  const one = normalise({
    targetRoot: "$resource",
    targetAttribute: "status",
    operator: "one of",
    criteria: "final",
  });
  assertEquals(holds(one, ["final"]), true);
  assertEquals(holds(one, ["draft", undefined]), false);
  const not = normalise({ targetAttribute: "x", operator: "not of", criteria: "[a, 'b']" });
  assertEquals(not.criteria, ["a", "b"]);
  assertEquals(holds(not, ["c"]), true);
  assertEquals(holds(not, ["b"]), false);
  assertEquals(holds(normalise({ operator: "empty" }), [undefined, ""]), true);
  assertEquals(holds(normalise({ operator: "not empty" }), ["v"]), true);
});

Deno.test("conditions: stamping and loud failures", () => {
  const c = normalise({
    targetRoot: "extension",
    targetAttribute: "url",
    operator: "one of",
    criteria: "http://x/y",
  });
  assertEquals(stampWhere(c), "where(url = 'http://x/y')");
  assertEquals(
    stampWhere(normalise({ targetAttribute: "a", operator: "not of", criteria: "b" })),
    undefined,
  );
  // multi-value one of is a gate, not a creation stamp (periodUnit s|min|h|d)
  assertEquals(
    stampWhere(normalise({
      targetAttribute: "timing.repeat.periodUnit",
      operator: "one of",
      criterias: ["s", "min", "h", "d"],
    })),
    undefined,
  );
  assertThrows(() => normalise({ operator: "matches", criteria: "x" }), ConditionError);
  assertThrows(() => normalise({ operator: "one of" }), ConditionError);
});

Deno.test("conditions: `type` compares the RM type of the node value", () => {
  const c = normalise({ targetAttribute: "items[at0132]", operator: "type", criteria: "DV_TEXT" });
  assertEquals(holds(c, ["DV_TEXT"]), true);
  assertEquals(holds(c, ["DV_CODED_TEXT"]), false);
  assertEquals(holds(c, [undefined]), false);
});
