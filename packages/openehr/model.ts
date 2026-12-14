import { indexOptXml, indexWebTemplate } from "./template_index.ts";
import { CompositionSource } from "./source.ts";
import { CompositionBuilder } from "./builder.ts";
import type { OpenEhrModel } from "./types.ts";

/** `OpenEhrModel` over ehrtslib. Supports both `{ xml }` OPTs and `{ webTemplate }` JSON. */
export const openEhrModel: OpenEhrModel = {
  index(opt) {
    if ("xml" in opt) return indexOptXml(opt.xml);
    return indexWebTemplate(opt.webTemplate as string | Record<string, unknown>);
  },
  source: (composition, template) => new CompositionSource(composition, template),
  builder: (template, defaults) => new CompositionBuilder(template, defaults),
};
