import { indexOptXml } from "./template_index.ts";
import { CompositionSource } from "./source.ts";
import { CompositionBuilder } from "./builder.ts";
import type { OpenEhrModel } from "./types.ts";

/** `OpenEhrModel` over ehrtslib. `{ webTemplate }` index input is not supported yet. */
export const openEhrModel: OpenEhrModel = {
  index(opt) {
    if ("xml" in opt) return indexOptXml(opt.xml);
    throw new Error("OpenEhrModel.index({ webTemplate }) is not implemented; pass { xml }");
  },
  source: (composition, template) => new CompositionSource(composition, template),
  builder: (template, defaults) => new CompositionBuilder(template, defaults),
};
