import json,time,urllib.request
out_path='/home/sameer/Music/NIGHT_SHIFT/runs/local-bench/digest-results.log'
def log(s):
    open(out_path,'a').write(s+'\n'); print(s, flush=True)
def call(model, system, prompt, maxtok):
    data=json.dumps({"model":model,"messages":[{"role":"system","content":system},{"role":"user","content":prompt}],"max_tokens":maxtok,"temperature":0.1,"stream":False}).encode()
    req=urllib.request.Request("http://127.0.0.1:11434/v1/chat/completions", data=data, headers={"Content-Type":"application/json"})
    t=time.time()
    try:
        with urllib.request.urlopen(req, timeout=540) as r:
            out=json.loads(r.read())
        msg=out["choices"][0]["message"]["content"]
        log(f"=== {model} chars={len(prompt)} wall={time.time()-t:.1f}s usage={out.get('usage')} out_chars={len(msg)}\n{msg[:1400]}")
    except Exception as e:
        log(f"=== {model} chars={len(prompt)} ERROR wall={time.time()-t:.1f}s: {e}")
digest = """FACTS for cycle 2 of run overnight-2026-12-23, date 2026-12-23T05:30:00Z.
Quality gate before: OK (all 6 conditions OK, coverage 93.4%, 0 failing conditions).
SonarQube Cloud findings before: 0 issues, 0 hotspots (branch main, live).
GitHub open night-shift issues: 0.
Deterministic selection: no actionable issue selected (all previously found issues completed in earlier cycles).
Triage work order: Backlog clear: no actionable SonarQube Cloud findings or open night-shift GitHub issues. Continue monitoring.
Tirion handoff: skipped; no issue selected; 0 files changed.
Checks: passed (exit 0; 99 tests passed; 33 seconds).
Sonar scan: skipped; no files changed.
Quality gate after: OK (all 6 conditions OK, coverage 93.4%, 0 failing conditions).
SonarQube Cloud findings after: 0 issues, 0 hotspots (branch main, live)."""
TRIAGE_SYS=("You are the Triage agent of NIGHT_SHIFT. Write a short plain-text work order (max 120 words). "
  "The deterministic selection is authoritative: if no issue was selected, your entire answer is exactly: "
  "'Backlog clear: no actionable SonarQube Cloud findings or open night-shift GitHub issues. Continue monitoring.' "
  "Never invent findings.")
triage_prompt=digest.replace("Tirion handoff: skipped; no issue selected; 0 files changed.\n","").replace("Checks: passed (exit 0; 99 tests passed; 33 seconds).\n","").replace("Sonar scan: skipped; no files changed.\n","").replace("Quality gate after: OK (all 6 conditions OK, coverage 93.4%, 0 failing conditions).\n","").replace("SonarQube Cloud findings after: 0 issues, 0 hotspots (branch main, live).","")
REP_SYS=("You are the Reporter agent of NIGHT_SHIFT. Write a concise Markdown morning report from the FACTS. "
  "Use exact headings: # Night Shift Morning Report, ## Summary, ## Quality gate, ## Fix handed to Tirion, ## Checks, ## Open findings, ## Needs you, ## Next night. "
  "Only state facts present in the FACTS. If handoff is skipped, say no fix was handed to Tirion. Under 300 words.")
log(f"start {time.strftime('%FT%TZ', time.gmtime())}")
call("qwen2.5:0.5b", TRIAGE_SYS, triage_prompt, 100)
call("qwen2.5:0.5b", REP_SYS, digest, 300)
call("qwen2.5:1.5b", TRIAGE_SYS, triage_prompt, 100)
call("qwen2.5:1.5b", REP_SYS, digest, 300)
log("done")
