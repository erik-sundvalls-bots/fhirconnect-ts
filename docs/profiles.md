# Engine profiles

A **profile** is a named set of defaults for the engine's options. You choose one profile per
conversion, and you can still override any single option for that call.

## The two profiles

### `spec` (default)

Follows the published FHIRconnect mapping grammar (v1.0.0). Where the grammar is silent or
ambiguous, this profile picks the strict reading. If a conversion would drop data, the run
reports an error (`strictness: fail`) instead of returning a partial result.

Use `spec` when you want output that matches the specification.

### `openfhir-compat`

The same engine, with a set of documented lenient defaults. These defaults reproduce choices
commonly made by other converters, for example filling in a few composition defaults, or warning
instead of failing when data is dropped. It exists so results can be compared like for like with
other converters.

Use `openfhir-compat` when you compare this library against another implementation.

## Options and divergences

Every place where the grammar is silent, or where converters commonly differ, has an id (`D01`,
`D02`, …) and a matching option. A profile only sets the default for each of those options; it
does not change anything else.

The full list, with the default of each profile side by side, is in the
[divergence table](divergences.md).

## Choosing a profile

In code, pass `profile` in the options:

```ts
toFhir(composition, program, { profile: "spec" });
toFhir(composition, program, { profile: "openfhir-compat" });

// Override one option on top of a profile
toFhir(composition, program, { profile: "spec", strictness: "warn" });
```

In the browser demo, use the **Engine profile** menu next to the Run button.
