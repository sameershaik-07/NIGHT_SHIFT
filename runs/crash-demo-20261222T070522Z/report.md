# Night Shift Morning Report

_Written by the deterministic scripted Reporter model (offline sample mode). Verified facts are in the run log._

## Summary

Quality gate status: ERROR before the fix, OK after the fix.

## Facts supplied to the reporter

```text
Write the Markdown morning report for run crash-demo, cycle 1, date 2026-12-22T07:05:27.262Z.

Request: Triage the repository's SonarQube Cloud and GitHub findings, hand the highest-value fix to Tirion, verify tests and the quality gate, and write the overnight report.

Quality gate before: {"ok":false,"status":"ERROR","source":"offline-sample","projectKey":"sameershaik-07_NIGHT_SHIFT","branch":"crash-demo","conditions":[{"metricKey":"new_security_rating","comparator":"GT","errorThreshold":"1","actualValue":"3","status":"ERROR"},{"metricKey":"new_coverage","comparator":"LT","errorThreshold":"80","actualValue":"96.8","status":"OK"},{"metricKey":"new_security_hotspots_reviewed","comparator":"LT","errorThreshold":"100","actualValue":"0.0","status":"ERROR"}],"failing":[{"metricKey":"new_security_rating","comparator":"GT","errorThreshold":"1","actualValue":"3","status":"ERROR"},{"metricKey":"new_security_hotspots_reviewed","comparator":"LT","errorThreshold":"100","actualValue":"0.0","status":"ERROR"}],"url":"https://sonarcloud.io/dashboard?id=sameershaik-07_NIGHT_SHIFT","fetchedAt":"2026-12-22T07:05:27.445Z"}

Findings before: {"ok":true,"source":"offline-sample","total":1,"issues":[{"key":"SAMPLE-1","rule":"javascript:S4790","type":"SECURITY_HOTSPOT","severity":"HIGH","component":"app/src/util.js","file":"app/src/util.js","line":21,"message":"Make sure this weak hashing algorithm is not used in a sensitive context.","effort":"15min","url":"https://sonarcloud.io/project/issues?id=sameershaik-07_NIGHT_SHIFT&open=SAMPLE-1"}],"hotspots":[{"key":"SAMPLE-1","rule":"javascript:S4790","type":"SECURITY_HOTSPOT","severity":"HIGH","component":"app/src/util.js","file":"app/src/util.js","line":21,"message":"Make sure this weak hashing algorithm is not used in a sensitive context.","effort":"15min","url":"https://sonarcloud.io/project/issues?id=sameershaik-07_NIGHT_SHIFT&open=SAMPLE-1","status":"TO_REVIEW"}],"selected":{"key":"SAMPLE-1","rule":"javascript:S4790","type":"SECURITY_HOTSPOT","severity":"HIGH","component":"app/src/util.js","file":"app/src/util.js","line":21,"message":"Make sure this weak hashing algorithm is not used in a sensitive context.","effort":"15min","url":"https://sonarcloud.io/project/issues?id=sameershaik-07_NIGHT_SHIFT&open=SAMPLE-1"},"fetchedAt":"2026-12-22T07:05:27.454Z"}

GitHub issues: {"ok":true,"source":"offline-sample","total":1,"issues":[{"number":1,"title":"Document the overnight crew runbook","labels":["documentation","chore"],"url":"https://github.com/sameershaik-07/NIGHT_SHIFT/issues/1"}],"fetchedAt":"2026-12-22T07:05:27.462Z"}

Triage…
```

## Needs you

Review the open findings and the run log before merging. No claim is made here beyond the supplied facts.
