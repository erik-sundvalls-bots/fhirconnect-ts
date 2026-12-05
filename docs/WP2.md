# WP2: compiler

`compile(set, contextName, templateIndex, opts)` turns an in-memory `MappingSet` plus an
`OpenEhrTemplateIndex` into an immutable, JSON-serialisable `CompiledProgram` (flat list of
`CompiledRule`s) or diagnostics. No file system access.

What it does:
- Registry by `metadata.name` (D03): `resolution: "strict"` (default) makes a duplicate name that is
  actually looked up an error; `"first-wins"` picks the definition in the nearest folder, then declaration
  order, with a warning. Grammar v0.0.1 files that name models by archetype id are resolved through
  `openEhrConfig.archetype` (info diagnostic).
- Extensions listed in a context are applied to the models they `extends`: `add` (appended, replaces a rule
  of the same name), `append` (`appendTo: parent.child` or a plain name, adds to `followedBy`), `overwrite`
  (nested rules and dotted names allowed; replaces the whole rule). `extensionOrder` (D06): declaration or name.
  Every compiled rule keeps the file and `yamlPath` it came from.
- Starts at `context.start`, follows `slotArchetype` (entered once per matching archetype instance below
  the slot) and `slotContext` (sub-contexts; context cycles are errors).
- Resolves `$archetype`, `$composition`, `$openehrRoot` (openEHR) and `$resource`, `$fhirRoot` (FHIR) into absolute
  paths. Each openEHR path (rule `with.openehr` and `openehrCondition.targetRoot`) is looked up in the index:
  `node`, `attribute` (found up to trailing RM attributes, e.g. `value/magnitude`, kept as `remainder`) or
  `none` with a typed warning `fc-compile-openehr-path-unresolved` (`-malformed` if the index cannot parse the path).
- Direction: `unidirectional` of the rule, else of the model, else `both`; filtering is the engine's job.

Assumption to confirm in WP7: the `$resource` of a slot model is the FHIR path of the slotting rule.

Pinned results over the oracle combinations are in `fixtures/compile-coverage.json`.

## Path resolution (after the follow-up)

Every `with.openehr` and `openehrCondition.targetRoot` is resolved against the template index
and recorded as `openehrResolution`:

| kind | meaning |
|---|---|
| `node` | the path denotes one or more template nodes |
| `attribute` | the path is a template node plus a trailing RM or FLAT attribute (`remainder`) |
| `name-mismatch` | the node id matches but the `name/value` (or `[id, 'Name']` shorthand) does not |
| `none` | not in the template (`reason`: `pruned`, `descendant-miss`, or `malformed`) |

`//` is a descendant axis (openEHR path / WP4 engine). The comma shorthand
`[id, 'Name']` is accepted as equal to `[id and name/value='Name']`. A name in the mapping
against a template node that does not constrain the name is a runtime filter and still
resolves.

### D35 `missingTemplateNode` (default `keep`)

openFHIR (`HelpersCreator`, Apache-2.0) **warns and skips** a mapping whose path is not in the
template, including its children: *"openEHR path '…' does not exist in the template ('…' not
found); the mapping is skipped."* The FHIRconnect spec does not say this. `keep` emits the rule
with `kind: "none"` and a warning; `skip` matches openFHIR.

### D36 `pathAxis` (default `child`)

The spec points at ordinary openEHR paths: `/` is a child, `//` a descendant. openFHIR's
`AqlToFlatPathConverter` treats **every** segment as a shallowest-descendant match (empty `//`
segments are skipped). `descendant` turns that on; it recovers paths that skip HISTORY / EVENT
nodes the web template would have dropped.

Oracle coverage on main after #12 was 5329 rules, 2821 nodes, 341 attributes, 1617 unresolved.
After this change (child axis, `keep`): 5328 rules, 2862 nodes, 341 attributes, 137 name-mismatches, 1438 unresolved
(1064 pruned, 374 descendant-miss). `pathAxis: "descendant"` raises nodes to 2895 and drops unresolved to 1405.
Pinned results (child axis, `keep`) are in `fixtures/compile-coverage.json`.

### D37 `unresolvedName` (default `error`)

Four oracle contexts (EPS patient summary, KDS person, KDS person pseudonymised, EHDS laboratory)
list mapping names that exist in no file of their corpus (`KDS_person_data.v0`,
`KDS_person_pseudo_cluster.v1`, `SECTION.adhoc.v1_medication_summary`,
`COMPOSITION.report-result.v1.DiagnosticReport`; their READMEs say "listed in the context but no
such file"). openFHIR ignores them and runs. `skip` does the same (warning
`fc-compile-unresolved-name`, tagged D37); the default stays an error. With `skip` all **36/36**
combinations compile (5745 rules, 10 dangling references).

### `preprocessor.hierarchy` (split)

The start model's `preprocessor.hierarchy` is kept on the program as `splits` (not as a rule, so
rule counts and path coverage are unchanged). The plain form (`with.fhir: $resource`,
`split.fhir.create: resource`, no `unique`) is `supported`; `with.openehr` is resolved like a rule
path (`$archetype` = the model's root in the template). Other forms (`unique`, `openehr.create`,
a `with.fhir` other than `$resource`) are kept with `supported: false` and a `reason`, and `toFhir`
reports them as `fc-engine-unsupported-rule`. Hierarchy blocks of models entered through a slot or a
`reference` are not collected yet (growth chart, blood pressure and similar Bundle contexts).
