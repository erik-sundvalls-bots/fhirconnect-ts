# bench/ (Phase-0 tooling)

One-off scripts that built the golden corpus and the round-trip baseline. Paths default to the
original working area; set `FC_WORK` to a directory containing `repos/` (clones of openFHIR and the
mapping library) and `tools/`.

| File                                | Purpose                                                                                                                                  |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `inventory.py`                      | inventory of mappings/templates/examples across the cloned repositories                                                                  |
| `genjobs.py`                        | writes oracle job lists                                                                                                                  |
| `../oracle/`                        | `Oracle.java` and `run.sh`: in-process openFHIR runner (needs JDK 21 and a built openFHIR)                                               |
| `mkgolden.py`                       | turns oracle results into `fixtures/golden`                                                                                              |
| `semdiff.py`                        | semantic leaf-multiset diff (recall, precision, F1) of two JSON documents; ignores ids, `fullUrl`, `uid`, `_type`, `meta`, `text`, UUIDs |
| `roundtrip_jobs.py`, `rt_report.py` | round-trip jobs and report; baseline in `roundtrip-baseline-*`                                                                           |
| `validate_schemas.py`               | validates the mapping library against the published JSON Schemas                                                                         |

WP9 replaces these with the TypeScript harness in `packages/bench`.
