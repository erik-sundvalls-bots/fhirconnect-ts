import ca.uhn.fhir.context.FhirContext;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.google.gson.JsonObject;
import com.nedap.archie.rm.composition.Composition;
import com.syntaric.openfhir.fc.schema.Spec;
import com.syntaric.openfhir.mapping.GenericTest;
import java.nio.file.*;
import java.util.List;
import org.apache.commons.io.IOUtils;
import org.ehrbase.openehr.sdk.serialisation.flatencoding.std.umarshal.FlatJsonUnmarshaller;
import org.ehrbase.openehr.sdk.serialisation.jsonencoding.CanonicalJson;
import org.ehrbase.openehr.sdk.webtemplate.parser.OPTParser;
import org.hl7.fhir.instance.model.api.IAnyResource;
import org.hl7.fhir.instance.model.api.IBaseBundle;
import org.hl7.fhir.instance.model.api.IBaseResource;

/**
 * Batch oracle around openFHIR core (the same wiring its own tests use).
 * Usage: java Oracle jobs.json
 * jobs.json: [{id, direction: tofhir|toopenehr, context, modelsDir, opt, input, outDir}]
 */
public class Oracle extends GenericTest {
    @Override protected void prepareState() {}

    static final ObjectMapper OM = new ObjectMapper();

    public static void main(String[] a) throws Exception {
        JsonNode jobs = OM.readTree(Files.readString(Path.of(a[0])));
        int reps = a.length > 1 ? Integer.parseInt(a[1]) : 1;
        ObjectMapper pretty = new ObjectMapper();
        for (JsonNode j : jobs) {
            String id = j.get("id").asText();
            Path out = Path.of(j.get("outDir").asText());
            Files.createDirectories(out);
            ObjectNode_ res = new ObjectNode_();
            try {
                Oracle o = new Oracle();
                long t0 = System.nanoTime();
                o.init();
                o.context = o.getContextFile(j.get("context").asText());
                String optXml = Files.readString(Path.of(j.get("opt").asText()));
                o.operationaltemplateSerialized = optXml;
                o.operationaltemplate = o.getOperationalTemplate();
                o.repo.initRepository(o.context, o.operationaltemplate, j.get("modelsDir").asText());
                o.webTemplate = new OPTParser(o.operationaltemplate).parse();
                long setupMs = (System.nanoTime() - t0) / 1_000_000;
                String input = Files.readString(Path.of(j.get("input").asText())).replaceAll("(?m)^\\s*//.*$", "");
                Spec.Version v = o.context.getSpec() != null && o.context.getSpec().getVersion() != null
                        ? o.context.getSpec().getVersion() : Spec.Version.R4;
                FhirContext fc = switch (v) {
                    case STU3 -> FhirContext.forDstu3();
                    case R4B -> FhirContext.forR4B();
                    case R5 -> FhirContext.forR5();
                    default -> FhirContext.forR4();
                };
                long best = Long.MAX_VALUE;
                String outStr = null;
                for (int r = 0; r < reps; r++) {
                    long t1 = System.nanoTime();
                    if (j.get("direction").asText().equals("tofhir")) {
                        Composition comp;
                        boolean canonical = input.contains("\"_type\"") && input.contains("COMPOSITION");
                        if (canonical) comp = new CanonicalJson().unmarshal(input);
                        else comp = new FlatJsonUnmarshaller().unmarshal(input, o.webTemplate);
                        IBaseBundle b = o.toFhir.compositionsToFhir(o.context, List.of(comp), o.webTemplate);
                        outStr = fc.newJsonParser().setPrettyPrint(true).encodeResourceToString(b);
                    } else {
                        IBaseResource res0 = fc.newJsonParser().parseResource(input);
                        Composition comp = o.toOpenEhr.fhirToCompositionRm(o.context, (IAnyResource) res0, o.webTemplate);
                        outStr = new CanonicalJson().marshal(comp);
                        JsonObject flat = o.toOpenEhr.fhirToFlatJsonObject(o.context, (IAnyResource) res0, o.webTemplate);
                        Files.writeString(out.resolve(id + ".flat.json"), flat.toString());
                        outStr = OM.writerWithDefaultPrettyPrinter().writeValueAsString(OM.readTree(outStr));
                    }
                    best = Math.min(best, (System.nanoTime() - t1) / 1000);
                }
                Files.writeString(out.resolve(id + ".out.json"), outStr);
                res.s = "OK setupMs=" + setupMs + " mapMicrosBest=" + best + " reps=" + reps;
            } catch (Throwable t) {
                java.io.StringWriter sw = new java.io.StringWriter();
                t.printStackTrace(new java.io.PrintWriter(sw));
                Files.writeString(out.resolve(id + ".error.txt"), sw.toString());
                res.s = "ERROR " + t.getClass().getSimpleName() + ": " + String.valueOf(t.getMessage()).split("\n")[0];
            }
            System.out.println("RESULT\t" + id + "\t" + res.s);
            System.out.flush();
        }
        System.exit(0);
    }

    static class ObjectNode_ { String s; }

    com.syntaric.openfhir.fc.schema.context.FhirConnectContext getContextFile(String path) throws Exception {
        return com.syntaric.openfhir.util.OpenFhirTestUtility.getYaml().readValue(
                Files.newInputStream(Path.of(path)), com.syntaric.openfhir.fc.schema.context.FhirConnectContext.class);
    }
}
