#!/bin/bash
# usage: run.sh jobs.json [reps]
HERE=$(cd $(dirname $0) && pwd)
O=${FC_WORK:-/workspace/fhirconnect-work}/repos/openfhir/core
CP="$HERE/classes:$(cat ${FC_WORK:-/workspace/fhirconnect-work}/tools/core-test.cp):$O/target/classes:$O/target/test-classes"
TZ=Europe/Ljubljana exec java -Xmx2g -cp "$CP" Oracle "$@" 2> "${ORACLE_LOG:-/dev/null}"
